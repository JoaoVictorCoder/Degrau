// Materiais (RF-11..14, RF-20, RNF-04): validação antes de agendar, arquivo
// fora da raiz pública, deduplicação por hash e download só com vínculo.
import fs from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { config } from "../config.ts";
import type { Ctx } from "../contexto.ts";
import { ErroApi, erros, sha256, uuid } from "../lib/util.ts";
import { extrairPaginas } from "../ingestao/pdf.ts";
import { caminhoArquivo, opcoesPorMaterial } from "../ingestao/worker.ts";
import { auditar, exigirUsuario, turmaComAcesso, turmaDoProfessor } from "./auth.ts";
import { uuidParam } from "./rotas-identidade.ts";

export interface EnvioMaterial {
  turmaId: string;
  topicoId: string;
  titulo: string;
  buf: Buffer;
  autorId: string | null;
  requestId?: string;
  conceitos?: string[];
}

/** Valida, persiste arquivo + job e retorna o material (usado pela rota e pelo seed). */
export async function registrarMaterial(ctx: Ctx, e: EnvioMaterial): Promise<{ material: Record<string, unknown>; duplicado: boolean }> {
  const topico = await ctx.db.one(`SELECT 1 FROM topicos WHERE id = $1 AND turma_id = $2`, [e.topicoId, e.turmaId]);
  if (!topico) throw erros.validacao("Tópico inválido para esta turma.");
  if (e.buf.length > config.arquivo.maxBytes) throw new ErroApi(413, "arquivo_grande", "Arquivo acima do limite de 20 MB.");
  const hash = sha256(e.buf);
  const existente = await ctx.db.one<Record<string, unknown>>(
    `SELECT id, titulo, status, etapa, paginas FROM materiais
      WHERE turma_id = $1 AND topico_id = $2 AND hash = $3 AND pipeline_versao = $4 AND status <> 'retirado'`,
    [e.turmaId, e.topicoId, hash, config.arquivo.pipelineVersao],
  );
  if (existente) return { material: existente, duplicado: true };

  // Validação completa antes do agendamento (assinatura, senha, páginas, texto útil).
  const paginas = await extrairPaginas(e.buf, { maxPaginas: config.arquivo.maxPaginas });

  const id = uuid();
  const storageKey = `${e.turmaId}/${id}.pdf`;
  const destino = caminhoArquivo(ctx, storageKey);
  await fs.mkdir(path.dirname(destino), { recursive: true });
  await fs.writeFile(destino, e.buf, { mode: 0o600 });
  if (e.conceitos) opcoesPorMaterial.set(id, { conceitos: e.conceitos });

  await ctx.db.tx(async (t) => {
    const v = await t.one<{ v: number }>(
      `SELECT COALESCE(MAX(versao), 0)::int + 1 AS v FROM materiais WHERE turma_id = $1 AND topico_id = $2 AND titulo = $3`,
      [e.turmaId, e.topicoId, e.titulo],
    );
    await t.query(
      `INSERT INTO materiais (id, turma_id, topico_id, titulo, storage_key, hash, versao, status, etapa, paginas, tamanho,
                              pipeline_versao, criado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'recebido','na fila',$8,$9,$10,$11)`,
      [id, e.turmaId, e.topicoId, e.titulo, storageKey, hash, v!.v, paginas.length, e.buf.length, config.arquivo.pipelineVersao, e.autorId],
    );
    await t.query(
      `INSERT INTO jobs_ingestao (id, material_id, status, pipeline_versao, request_id) VALUES ($1,$2,'pendente',$3,$4)`,
      [uuid(), id, config.arquivo.pipelineVersao, e.requestId ?? null],
    );
  });
  return { material: { id, titulo: e.titulo, status: "recebido", etapa: "na fila", paginas: paginas.length }, duplicado: false };
}

export async function rotasMateriais(app: FastifyInstance, ctx: Ctx) {
  const db = ctx.db;

  app.post<{ Params: { id: string } }>("/api/v1/turmas/:id/materiais", async (req, reply) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    if (!req.isMultipart()) throw new ErroApi(415, "tipo_invalido", "Envie o PDF como multipart/form-data.");
    const campos: Record<string, string> = {};
    let arquivo: { buf: Buffer; nome: string; mime: string } | null = null;
    for await (const parte of req.parts()) {
      if (parte.type === "file") {
        const buf = await parte.toBuffer();
        if (parte.file.truncated) throw new ErroApi(413, "arquivo_grande", "Arquivo acima do limite de 20 MB.");
        arquivo = { buf, nome: parte.filename, mime: parte.mimetype };
      } else {
        campos[parte.fieldname] = String(parte.value ?? "");
      }
    }
    if (!arquivo) throw erros.validacao("Selecione um arquivo PDF.");
    if (!/\.pdf$/i.test(arquivo.nome) || !["application/pdf", "application/x-pdf", "application/octet-stream"].includes(arquivo.mime)) {
      throw new ErroApi(415, "tipo_invalido", "Somente PDF com texto é aceito nesta versão. Slides podem ser exportados como PDF.");
    }
    const titulo = (campos.titulo ?? "").trim().slice(0, 200) || arquivo.nome.replace(/\.pdf$/i, "").slice(0, 200);
    const topicoId = uuidParam(campos.topico_id ?? "");
    const r = await registrarMaterial(ctx, { turmaId: t.id, topicoId, titulo, buf: arquivo.buf, autorId: u.id, requestId: req.id });
    await auditar(db, req, r.duplicado ? "enviar_material_duplicado" : "enviar_material", "material", String(r.material.id));
    return reply.code(r.duplicado ? 200 : 202).send({ material: r.material, duplicado: r.duplicado });
  });

  app.get<{ Params: { id: string } }>("/api/v1/turmas/:id/materiais", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const materiais = await db.query(
      `SELECT m.id, m.titulo, m.versao, m.status, m.etapa, m.paginas, m.tamanho, m.erro_codigo, m.erro_mensagem,
              m.criado_em, m.pronto_em, m.retirado_em, tp.id AS topico_id, tp.nome AS topico,
              (SELECT count(*)::int FROM chunks c WHERE c.material_id = m.id) AS chunks,
              (SELECT COALESCE(array_agg(c.nome ORDER BY c.nome), '{}') FROM conceitos c
                 JOIN conceito_material cm ON cm.conceito_id = c.id
                WHERE cm.material_id = m.id AND c.unificado_em IS NULL) AS conceitos
         FROM materiais m JOIN topicos tp ON tp.id = m.topico_id
        WHERE m.turma_id = $1 ORDER BY m.criado_em DESC`,
      [t.id],
    );
    return { materiais };
  });

  async function materialDoProfessor(req: { params: { id: string } } & Parameters<typeof exigirUsuario>[0]) {
    const u = exigirUsuario(req);
    const m = await db.one<{ id: string; turma_id: string; status: string }>(`SELECT id, turma_id, status FROM materiais WHERE id = $1`, [
      uuidParam(req.params.id),
    ]);
    if (!m) throw erros.naoEncontrado();
    await turmaDoProfessor(db, u, m.turma_id);
    return m;
  }

  app.post<{ Params: { id: string } }>("/api/v1/materiais/:id/reprocessar", async (req, reply) => {
    const m = await materialDoProfessor(req);
    if (m.status !== "erro") throw erros.conflito("estado_invalido", "Só materiais com erro podem ser reprocessados.");
    const jobId = uuid();
    await db.tx(async (t) => {
      await t.query(`UPDATE materiais SET status = 'recebido', etapa = 'na fila', erro_codigo = NULL, erro_mensagem = NULL WHERE id = $1`, [m.id]);
      await t.query(`INSERT INTO jobs_ingestao (id, material_id, status, pipeline_versao, request_id) VALUES ($1,$2,'pendente',$3,$4)`, [
        jobId,
        m.id,
        config.arquivo.pipelineVersao,
        req.id,
      ]);
    });
    await auditar(db, req, "reprocessar_material", "material", m.id);
    return reply.code(202).send({ job_id: jobId });
  });

  // Retirada lógica: some da busca imediatamente; histórico preservado (RF-14).
  app.delete<{ Params: { id: string } }>("/api/v1/materiais/:id", async (req, reply) => {
    const m = await materialDoProfessor(req);
    await db.query(`UPDATE materiais SET status = 'retirado', etapa = 'retirado', retirado_em = now() WHERE id = $1`, [m.id]);
    await db.query(`UPDATE jobs_ingestao SET status = 'erro', erro = 'retirado' WHERE material_id = $1 AND status IN ('pendente','executando')`, [m.id]);
    await auditar(db, req, "retirar_material", "material", m.id);
    return reply.code(204).send();
  });

  // Leitor de material: abre o PDF autorizado; ?page orienta o cliente.
  app.get<{ Params: { id: string } }>("/api/v1/materiais/:id/arquivo", async (req, reply) => {
    const u = exigirUsuario(req);
    const m = await db.one<{ turma_id: string; status: string; storage_key: string; titulo: string }>(
      `SELECT turma_id, status, storage_key, titulo FROM materiais WHERE id = $1`,
      [uuidParam(req.params.id)],
    );
    if (!m) throw erros.naoEncontrado();
    const t = await turmaComAcesso(db, u, m.turma_id);
    if (m.status === "retirado") throw new ErroApi(410, "material_retirado", "Este material foi retirado pelo professor.");
    if (u.papel === "aluno" && m.status !== "pronto") throw erros.naoEncontrado();
    void t;
    const buf = await fs.readFile(caminhoArquivo(ctx, m.storage_key));
    return reply
      .header("content-type", "application/pdf")
      .header("content-disposition", `inline; filename="material.pdf"`)
      .header("cache-control", "private, no-store")
      .header("content-security-policy", "sandbox")
      .send(buf);
  });
}
