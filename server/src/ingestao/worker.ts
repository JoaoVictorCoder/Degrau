// Worker de ingestão com jobs persistidos (DEC-10, RNF-07): o job é gravado
// antes do processamento; o worker reivindica com lease, envia heartbeat, faz
// até 3 tentativas com backoff + jitter e publica a versão ativa atomicamente.
// Jobs com lease vencido (processo morto) são retomados automaticamente.
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config.ts";
import type { Ctx } from "../contexto.ts";
import { vetorSql } from "../db/index.ts";
import { comOrcamento, OrcamentoEsgotado } from "../ai/orcamento.ts";
import { ErroProvedor } from "../ai/anthropic.ts";
import { comTimeout, normalizarTexto, uuid } from "../lib/util.ts";
import { segmentar } from "./chunker.ts";
import { ErroPdf, extrairPaginas } from "./pdf.ts";

const LEASE_S = 120;

interface Job {
  id: string;
  material_id: string;
  tentativas: number;
  request_id: string | null;
}

interface Material {
  id: string;
  turma_id: string;
  topico_id: string;
  titulo: string;
  storage_key: string;
}

export function caminhoArquivo(ctx: Ctx, storageKey: string): string {
  // storage_key é gerado pelo servidor (uuid); nunca vem do nome enviado.
  if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/.test(storageKey)) throw new Error("storage_key inválido");
  return path.join(ctx.dirArquivos, storageKey);
}

async function reivindicar(ctx: Ctx): Promise<Job | undefined> {
  return ctx.db.one<Job>(
    `UPDATE jobs_ingestao j
        SET status = 'executando', tentativas = j.tentativas + 1,
            lease_ate = now() + ($1 || ' seconds')::interval, heartbeat_em = now(), atualizado_em = now()
      WHERE j.id = (
        SELECT id FROM jobs_ingestao
         WHERE (status = 'pendente' AND proximo_retry_em <= now())
            OR (status = 'executando' AND lease_ate < now())
         ORDER BY criado_em
         LIMIT 1
         FOR UPDATE SKIP LOCKED)
      RETURNING j.id, j.material_id, j.tentativas, j.request_id`,
    [String(LEASE_S)],
  );
}

async function etapa(ctx: Ctx, job: Job, nome: string) {
  await ctx.db.query(
    `UPDATE jobs_ingestao SET etapa = $2, heartbeat_em = now(), lease_ate = now() + ($3 || ' seconds')::interval,
            atualizado_em = now() WHERE id = $1`,
    [job.id, nome, String(LEASE_S)],
  );
  await ctx.db.query(`UPDATE materiais SET status = 'processando', etapa = $2 WHERE id = $1 AND status <> 'retirado'`, [
    job.material_id,
    nome,
  ]);
}

export interface OpcoesIngestao {
  /** Conceitos fornecidos (ex.: seed revisado pelo professor), dispensando a extração por IA. */
  conceitos?: string[];
}

export const opcoesPorMaterial = new Map<string, OpcoesIngestao>();

async function processar(ctx: Ctx, job: Job): Promise<void> {
  const m = await ctx.db.one<Material>(
    `SELECT id, turma_id, topico_id, titulo, storage_key FROM materiais WHERE id = $1`,
    [job.material_id],
  );
  if (!m) return;

  await etapa(ctx, job, "extraindo");
  const buf = await fs.readFile(caminhoArquivo(ctx, m.storage_key));
  const paginas = await extrairPaginas(buf, { maxPaginas: config.arquivo.maxPaginas });

  await etapa(ctx, job, "segmentando");
  const chunks = segmentar(paginas, config.chunker);

  await etapa(ctx, job, "vetorizando");
  const vetores: number[][] = [];
  for (let i = 0; i < chunks.length; i += 32) {
    vetores.push(...(await ctx.emb.embed(chunks.slice(i, i + 32).map((c) => c.conteudo), "passage")));
    await etapa(ctx, job, "vetorizando");
  }
  for (const v of vetores) {
    if (v.length !== ctx.emb.dimensao) throw new Error("dimensão de embedding incompatível");
  }

  await etapa(ctx, job, "conceitos");
  let conceitos = opcoesPorMaterial.get(m.id)?.conceitos;
  if (!conceitos) {
    try {
      const textoTodo = paginas.map((p) => p.texto).join("\n");
      const r = await comOrcamento(
        ctx.db,
        { turmaId: m.turma_id, tipo: "conceitos", modelo: ctx.ia.modelo, estimativa: 20_000, jobId: job.id },
        () => ctx.ia.extrairConceitos(m.titulo, textoTodo),
      );
      conceitos = r.conceitos;
    } catch (e) {
      // Falha na taxonomia não bloqueia o material: usa "não classificado" (RF-17).
      ctx.log.warn({ job: job.id, erro: (e as Error).message }, "extração de conceitos falhou");
      conceitos = [];
    }
  }

  // Publicação atômica: chunks, conceitos e status "pronto" na mesma transação.
  await ctx.db.tx(async (t) => {
    const atual = await t.one<{ status: string }>(`SELECT status FROM materiais WHERE id = $1 FOR UPDATE`, [m.id]);
    if (!atual || atual.status === "retirado") return;
    // Se o job expirou (timeout) e foi marcado como falho, não publica.
    const j = await t.one<{ status: string }>(`SELECT status FROM jobs_ingestao WHERE id = $1 FOR UPDATE`, [job.id]);
    if (j?.status !== "executando") return;
    await t.query(`DELETE FROM chunks WHERE material_id = $1`, [m.id]);
    const ids: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]!;
      const id = uuid();
      ids.push(id);
      await t.query(
        `INSERT INTO chunks (id, material_id, turma_id, topico_id, ordinal, conteudo, token_count, pagina_inicio,
                             pagina_fim, ancoras, embedding, embedding_modelo, embedding_dim, chunker_versao)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::vector,$12,$13,$14)`,
        [
          id, m.id, m.turma_id, m.topico_id, c.ordinal, c.conteudo, c.tokens, c.paginaInicio, c.paginaFim,
          JSON.stringify(c.ancoras), vetorSql(vetores[i]!), ctx.emb.modelo, ctx.emb.dimensao, config.chunker.versao,
        ],
      );
    }
    const vistos = new Set<string>();
    for (const nome of conceitos!) {
      const nn = normalizarTexto(nome);
      if (!nn || vistos.has(nn)) continue;
      vistos.add(nn);
      const c = await t.one<{ id: string }>(
        `INSERT INTO conceitos (id, turma_id, nome, nome_normalizado) VALUES ($1, $2, $3, $4)
         ON CONFLICT (turma_id, nome_normalizado) DO UPDATE SET nome = conceitos.nome
         RETURNING id`,
        [uuid(), m.turma_id, nome.trim().slice(0, 80), nn],
      );
      await t.query(`INSERT INTO conceito_material VALUES ($1, $2) ON CONFLICT DO NOTHING`, [c!.id, m.id]);
      for (let i = 0; i < chunks.length; i++) {
        if (normalizarTexto(chunks[i]!.conteudo).includes(nn)) {
          await t.query(`INSERT INTO conceito_chunk VALUES ($1, $2) ON CONFLICT DO NOTHING`, [c!.id, ids[i]]);
        }
      }
    }
    await t.query(
      `UPDATE materiais SET status = 'pronto', etapa = 'publicado', paginas = $2, pronto_em = now(),
              embedding_modelo = $3, embedding_dim = $4, erro_codigo = NULL, erro_mensagem = NULL WHERE id = $1`,
      [m.id, paginas.length, ctx.emb.modelo, ctx.emb.dimensao],
    );
    await t.query(`UPDATE jobs_ingestao SET status = 'concluido', etapa = 'publicado', atualizado_em = now() WHERE id = $1`, [
      job.id,
    ]);
  });
  opcoesPorMaterial.delete(m.id);
}

function falhaTransitoria(e: unknown): boolean {
  if (e instanceof ErroPdf) return false;
  if (e instanceof ErroProvedor) return e.transitorio;
  if (e instanceof OrcamentoEsgotado) return false;
  return true;
}

async function registrarFalha(ctx: Ctx, job: Job, e: unknown) {
  const transitoria = falhaTransitoria(e);
  const esgotou = job.tentativas >= config.arquivo.tentativasJob;
  const codigo = e instanceof ErroPdf ? e.codigo : e instanceof OrcamentoEsgotado ? "orcamento" : "falha_processamento";
  const mensagem =
    e instanceof ErroPdf
      ? e.message
      : e instanceof OrcamentoEsgotado
        ? "Orçamento de IA da turma esgotado hoje. Tente reprocessar amanhã."
        : "Falha temporária ao processar o material.";
  ctx.log.warn({ job: job.id, request_id: job.request_id, codigo, tentativa: job.tentativas, erro: (e as Error)?.message });
  if (transitoria && !esgotou) {
    const atraso = Math.min(60, 5 * 2 ** (job.tentativas - 1)) * 1000 + Math.floor(Math.random() * 1000);
    await ctx.db.query(
      `UPDATE jobs_ingestao SET status = 'pendente', erro = $2, proximo_retry_em = now() + ($3 || ' milliseconds')::interval,
              lease_ate = NULL, atualizado_em = now() WHERE id = $1`,
      [job.id, codigo, String(atraso)],
    );
    await ctx.db.query(`UPDATE materiais SET etapa = 'aguardando nova tentativa' WHERE id = $1 AND status <> 'retirado'`, [
      job.material_id,
    ]);
    return;
  }
  // Erro definitivo: nenhum índice parcial (a publicação é atômica).
  await ctx.db.query(`UPDATE jobs_ingestao SET status = 'erro', erro = $2, lease_ate = NULL, atualizado_em = now() WHERE id = $1`, [
    job.id,
    codigo,
  ]);
  await ctx.db.query(
    `UPDATE materiais SET status = 'erro', etapa = 'erro', erro_codigo = $2, erro_mensagem = $3 WHERE id = $1 AND status <> 'retirado'`,
    [job.material_id, codigo, esgotou && transitoria ? "Falha ao processar após 3 tentativas. Use “reprocessar”." : mensagem],
  );
}

/** Processa um job, se houver. Retorna true se trabalhou. */
export async function executarUmJob(ctx: Ctx): Promise<boolean> {
  const job = await reivindicar(ctx);
  if (!job) return false;
  try {
    await comTimeout(processar(ctx, job), config.arquivo.timeoutJobMs, "timeout_job");
  } catch (e) {
    await registrarFalha(ctx, job, e);
  }
  return true;
}

export function iniciarWorker(ctx: Ctx, intervaloMs = 1000): () => void {
  let parar = false;
  let ocupado = false;
  const tick = async () => {
    if (parar || ocupado) return;
    ocupado = true;
    try {
      while (!parar && (await executarUmJob(ctx))) {
        /* drena a fila */
      }
    } catch (e) {
      ctx.log.error({ erro: (e as Error).message }, "worker de ingestão");
    } finally {
      ocupado = false;
    }
  };
  const h = setInterval(tick, intervaloMs);
  void tick();
  return () => {
    parar = true;
    clearInterval(h);
  };
}
