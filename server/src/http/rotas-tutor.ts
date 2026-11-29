// Sessões de dúvida e turnos (RF-21..34). Sequência SSE: accepted → status* →
// delta* (somente texto aprovado) → references → done. Heartbeat a cada 15 s.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod/v4";
import { config } from "../config.ts";
import type { Ctx } from "../contexto.ts";
import { ErroProvedor } from "../ai/anthropic.ts";
import { comTimeout, ErroApi, erros, sha256, uuid } from "../lib/util.ts";
import { concluir } from "../tutor/politica.ts";
import { executarTurno, type ResultadoTurno, type SessaoRow } from "../tutor/motor.ts";
import { exigirPapel, exigirUsuario } from "./auth.ts";
import { uuidParam } from "./rotas-identidade.ts";

// Com atividade_id, o tópico vem da atividade (topico_id é opcional).
const NovaSessao = z
  .object({ turma_id: z.string().uuid(), topico_id: z.string().uuid().optional(), atividade_id: z.string().uuid().optional() })
  .refine((b) => b.topico_id || b.atividade_id, { message: "Informe o tópico ou a atividade." });
const NovaMensagem = z.object({
  conteudo: z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(1, "Escreva uma mensagem.").max(config.tutor.maxCaracteres, "Mensagem acima de 4.000 caracteres.")),
});

interface TurnoRow {
  id: string;
  status: "aceito" | "processando" | "concluido" | "falho";
  payload_hash: string;
  execucao: number;
  erro: string | null;
}

class Sse {
  private seq = 0;
  private fechado = false;
  private hb: NodeJS.Timeout;
  private reply: FastifyReply;
  constructor(reply: FastifyReply, requestId: string) {
    this.reply = reply;
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-request-id": requestId,
    });
    reply.raw.on("close", () => {
      this.fechado = true;
      clearInterval(this.hb);
    });
    this.hb = setInterval(() => this.enviar("heartbeat", {}), 15_000);
  }
  enviar(evento: string, dados: unknown) {
    if (this.fechado) return; // queda do cliente não desfaz o turno
    this.reply.raw.write(`id: ${++this.seq}\nevent: ${evento}\ndata: ${JSON.stringify(dados)}\n\n`);
  }
  fim() {
    clearInterval(this.hb);
    if (!this.fechado) this.reply.raw.end();
    this.fechado = true;
  }
}

/** Divide o texto aprovado em segmentos (o texto já foi validado por inteiro). */
function segmentos(texto: string): string[] {
  const out: string[] = [];
  const palavras = texto.split(/(\s+)/);
  let atual = "";
  for (const p of palavras) {
    atual += p;
    if (atual.length >= 48) {
      out.push(atual);
      atual = "";
    }
  }
  if (atual) out.push(atual);
  return out;
}

async function transmitirResultado(sse: Sse, r: ResultadoTurno) {
  for (const s of segmentos(r.mensagemTutor.conteudo)) sse.enviar("delta", { campo: "texto", texto: s });
  if (r.mensagemTutor.pergunta) sse.enviar("delta", { campo: "pergunta", texto: r.mensagemTutor.pergunta });
  sse.enviar("references", { citacoes: r.citacoes.map(citacaoPublica) });
  sse.enviar("done", {
    turn_id: r.turnoId,
    mensagem_id: r.mensagemTutor.id,
    tipo: r.tipo,
    nivel: r.mensagemTutor.nivel,
    sessao: { nivel: r.sessao.nivel, estado: r.sessao.estado, tentativas: r.sessao.tentativas, versao: r.sessao.lockVersion },
  });
}

function citacaoPublica(c: { ref: string; materialId: string; titulo: string; pagina: number; trecho: string; materialVersao: number }) {
  return { ref: c.ref, material_id: c.materialId, titulo: c.titulo, pagina: c.pagina, trecho: c.trecho, versao: c.materialVersao };
}

export async function rotasTutor(app: FastifyInstance, ctx: Ctx) {
  const db = ctx.db;

  async function sessaoDoAluno(req: FastifyRequest, id: string): Promise<SessaoRow & { turma_status: string }> {
    const u = exigirPapel(req, "aluno");
    const s = await db.one<SessaoRow & { turma_status: string }>(
      `SELECT s.*, t.status AS turma_status FROM sessoes s JOIN turmas t ON t.id = s.turma_id
        WHERE s.id = $1 AND s.aluno_id = $2
          AND EXISTS (SELECT 1 FROM matriculas m WHERE m.turma_id = s.turma_id AND m.aluno_id = s.aluno_id AND m.status = 'ativa')`,
      [uuidParam(id), u.id],
    );
    if (!s) throw erros.naoEncontrado();
    return s;
  }

  /** Resultado de um turno já confirmado, lido do banco (replay idempotente). */
  async function carregarResultado(turnoId: string): Promise<ResultadoTurno | null> {
    const t = await db.one<{ id: string; tipo_resposta: ResultadoTurno["tipo"]; motivo: string; sessao_id: string }>(
      `SELECT id, tipo_resposta, motivo, sessao_id FROM turnos WHERE id = $1 AND status = 'concluido'`,
      [turnoId],
    );
    if (!t) return null;
    const m = await db.one<{ id: string; conteudo: string; pergunta: string | null; nivel: number }>(
      `SELECT id, conteudo, pergunta, nivel FROM mensagens WHERE turno_id = $1 AND autor = 'tutor'`,
      [turnoId],
    );
    const cit = await db.query<{ ref: string; material_id: string; titulo: string; pagina: number; trecho: string; material_versao: number }>(
      `SELECT c.ref, c.material_id, mt.titulo, c.pagina, c.trecho, c.material_versao FROM citacoes c
         JOIN materiais mt ON mt.id = c.material_id WHERE c.mensagem_id = $1 ORDER BY c.ordem`,
      [m!.id],
    );
    const s = await db.one<{ nivel_pista: number; estado: ResultadoTurno["sessao"]["estado"]; tentativas_incorretas: number; lock_version: number }>(
      `SELECT nivel_pista, estado, tentativas_incorretas, lock_version FROM sessoes WHERE id = $1`,
      [t.sessao_id],
    );
    return {
      turnoId: t.id,
      tipo: t.tipo_resposta,
      motivo: t.motivo,
      mensagemTutor: m!,
      citacoes: cit.map((c, i) => ({
        ref: c.ref,
        chunkId: "",
        materialId: c.material_id,
        materialVersao: c.material_versao,
        titulo: c.titulo,
        pagina: c.pagina,
        trecho: c.trecho,
        ordem: i,
      })),
      sessao: { nivel: s!.nivel_pista, estado: s!.estado, tentativas: s!.tentativas_incorretas, lockVersion: s!.lock_version },
    };
  }

  // ---------- Sessões ----------
  app.post("/api/v1/sessoes", async (req, reply) => {
    const u = exigirPapel(req, "aluno");
    const b = NovaSessao.parse(req.body);
    const t = await db.one<{ status: string; politica_atual_id: string }>(
      `SELECT t.status, t.politica_atual_id FROM turmas t
         JOIN matriculas m ON m.turma_id = t.id AND m.aluno_id = $2 AND m.status = 'ativa'
        WHERE t.id = $1`,
      [b.turma_id, u.id],
    );
    if (!t) throw erros.naoEncontrado();
    if (t.status !== "ativa") throw erros.conflito("turma_arquivada", "Esta turma foi arquivada e não aceita novas dúvidas.");
    let topicoId = b.topico_id;
    let atividade: { id: string; enunciado: string } | null = null;
    if (b.atividade_id) {
      const a = await db.one<{ id: string; topico_id: string; enunciado: string; status: string }>(
        `SELECT id, topico_id, enunciado, status FROM atividades WHERE id = $1 AND turma_id = $2`,
        [b.atividade_id, b.turma_id],
      );
      if (!a) throw erros.naoEncontrado();
      // Retoma a sessão em andamento desta atividade em vez de abrir outra.
      const aberta = await db.one<{ id: string }>(
        `SELECT id FROM sessoes WHERE atividade_id = $1 AND aluno_id = $2 AND estado IN ('aberta', 'aguardando_confirmacao')
          ORDER BY criada_em DESC LIMIT 1`,
        [a.id, u.id],
      );
      if (aberta) return reply.code(200).send({ sessao: await detalheSessao(aberta.id) });
      if (a.status !== "publicada") throw erros.conflito("atividade_encerrada", "Esta atividade foi encerrada pelo professor.");
      topicoId = a.topico_id;
      atividade = a;
    }
    const topico = await db.one<{ ativo: boolean }>(`SELECT ativo FROM topicos WHERE id = $1 AND turma_id = $2`, [topicoId, b.turma_id]);
    if (!topico?.ativo) throw erros.naoEncontrado();
    const pronto = await db.one(`SELECT 1 FROM materiais WHERE topico_id = $1 AND status = 'pronto' LIMIT 1`, [topicoId]);
    if (!pronto) {
      throw erros.conflito("sem_material", "Este tópico ainda não tem material pronto. Aguarde o professor publicar o material.");
    }
    const id = uuid();
    // Política congelada na abertura (RN-13). Numa atividade, o enunciado é a
    // dúvida inicial: o tutor já sabe em que questão o aluno está trabalhando.
    await db.query(
      `INSERT INTO sessoes (id, aluno_id, turma_id, topico_id, politica_versao_id, atividade_id, pergunta_inicial)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, u.id, b.turma_id, topicoId, t.politica_atual_id, atividade?.id ?? null, atividade?.enunciado ?? null],
    );
    return reply.code(201).send({ sessao: await detalheSessao(id) });
  });

  async function detalheSessao(id: string) {
    const s = await db.one<Record<string, unknown>>(
      `SELECT s.id, s.turma_id, s.topico_id, tp.nome AS topico, s.nivel_pista AS nivel, s.tentativas_incorretas AS tentativas,
              s.estado, s.pergunta_inicial, s.criada_em, s.encerrada_em, s.lock_version AS versao,
              p.modo, p.n, p.versao AS politica_versao,
              (SELECT string_agg(m.titulo, ' · ' ORDER BY m.criado_em) FROM materiais m
                WHERE m.topico_id = s.topico_id AND m.status = 'pronto') AS materiais,
              CASE WHEN a.id IS NULL THEN NULL
                   ELSE json_build_object('id', a.id, 'titulo', a.titulo, 'enunciado', a.enunciado, 'prazo', a.prazo::text) END AS atividade
         FROM sessoes s JOIN topicos tp ON tp.id = s.topico_id JOIN politica_versoes p ON p.id = s.politica_versao_id
         LEFT JOIN atividades a ON a.id = s.atividade_id
        WHERE s.id = $1`,
      [id],
    );
    const msgs = await db.query<Record<string, unknown> & { id: string }>(
      `SELECT m.id, m.autor, m.conteudo, m.pergunta, m.nivel, m.tipo, m.criada_em, m.turno_id
         FROM mensagens m WHERE m.sessao_id = $1 ORDER BY m.posicao`,
      [id],
    );
    const cits = await db.query<{ mensagem_id: string } & Record<string, unknown>>(
      `SELECT c.mensagem_id, c.ref, c.material_id, mt.titulo, c.pagina, c.trecho, c.material_versao AS versao,
              (mt.status = 'retirado') AS retirado
         FROM citacoes c JOIN mensagens m ON m.id = c.mensagem_id JOIN materiais mt ON mt.id = c.material_id
        WHERE m.sessao_id = $1 ORDER BY c.ordem`,
      [id],
    );
    return {
      ...s,
      politica: { modo: s!.modo, n: s!.n, versao: s!.politica_versao },
      mensagens: msgs.map((m) => ({ ...m, citacoes: cits.filter((c) => c.mensagem_id === m.id).map(({ mensagem_id, ...c }) => c) })),
    };
  }

  app.get<{ Querystring: { turma_id?: string } }>("/api/v1/sessoes", async (req) => {
    const u = exigirPapel(req, "aluno");
    const sessoes = await db.query(
      `SELECT s.id, s.turma_id, s.topico_id, tp.nome AS topico, s.estado, s.nivel_pista AS nivel, s.pergunta_inicial,
              s.criada_em, s.atualizada_em, s.atividade_id, a.titulo AS atividade_titulo
         FROM sessoes s JOIN topicos tp ON tp.id = s.topico_id LEFT JOIN atividades a ON a.id = s.atividade_id
        WHERE s.aluno_id = $1 AND ($2::uuid IS NULL OR s.turma_id = $2::uuid)
        ORDER BY s.atualizada_em DESC LIMIT 100`,
      [u.id, req.query.turma_id ? uuidParam(req.query.turma_id) : null],
    );
    return { sessoes };
  });

  app.get<{ Params: { id: string } }>("/api/v1/sessoes/:id", async (req) => {
    const s = await sessaoDoAluno(req, req.params.id);
    return { sessao: await detalheSessao(s.id) };
  });

  // ---------- Conclusão (RF-32 / RN-11) ----------
  app.post<{ Params: { id: string } }>("/api/v1/sessoes/:id/conclusao", async (req) => {
    const s = await sessaoDoAluno(req, req.params.id);
    const { acao } = z.object({ acao: z.enum(["confirmar_resolucao", "encerrar", "continuar"]) }).parse(req.body);
    if (acao === "continuar") {
      if (s.estado === "aguardando_confirmacao") {
        await db.query(`UPDATE sessoes SET estado = 'aberta', lock_version = lock_version + 1 WHERE id = $1`, [s.id]);
      }
      return { sessao: await detalheSessao(s.id) };
    }
    const r = concluir(s.estado, acao);
    if ("erro" in r) throw erros.conflito("transicao_invalida", r.erro);
    const upd = await db.query(
      `UPDATE sessoes SET estado = $2, encerrada_em = now(), lock_version = lock_version + 1, atualizada_em = now()
        WHERE id = $1 AND lock_version = $3 RETURNING id`,
      [s.id, r.estado, s.lock_version],
    );
    if (!upd[0]) throw erros.conflito("conflito_sessao", "A sessão mudou. Recarregue.");
    return { sessao: await detalheSessao(s.id) };
  });

  // ---------- Turnos ----------
  app.get<{ Params: { id: string; turnoId: string } }>("/api/v1/sessoes/:id/turnos/:turnoId", async (req) => {
    const s = await sessaoDoAluno(req, req.params.id);
    const t = await db.one<{ id: string; status: string; erro: string | null }>(
      `SELECT id, status, erro FROM turnos WHERE id = $1 AND sessao_id = $2`,
      [uuidParam(req.params.turnoId), s.id],
    );
    if (!t) throw erros.naoEncontrado();
    const r = t.status === "concluido" ? await carregarResultado(t.id) : null;
    return {
      turno: {
        id: t.id,
        status: t.status,
        erro: t.erro,
        resposta: r && { ...r.mensagemTutor, tipo: r.tipo, citacoes: r.citacoes.map(citacaoPublica) },
        sessao: r?.sessao ?? null,
      },
    };
  });

  app.post<{ Params: { id: string } }>("/api/v1/sessoes/:id/mensagens", async (req, reply) => {
    const s = await sessaoDoAluno(req, req.params.id);
    const chave = String(req.headers["idempotency-key"] ?? "");
    if (!/^[\w-]{8,100}$/.test(chave)) throw erros.validacao("Cabeçalho Idempotency-Key ausente ou inválido.");
    const { conteudo } = NovaMensagem.parse(req.body);
    const payloadHash = sha256(conteudo);

    // Erros de entrada e autorização acontecem ANTES de abrir o stream.
    let turno = await db.one<TurnoRow>(
      `SELECT id, status, payload_hash, execucao, erro FROM turnos WHERE sessao_id = $1 AND idempotency_key = $2`,
      [s.id, chave],
    );
    if (turno && turno.payload_hash !== payloadHash) {
      throw erros.conflito("idempotencia_conflito", "Esta chave já foi usada com outro conteúdo.");
    }
    if (turno?.status === "concluido") {
      const r = await carregarResultado(turno.id);
      const sse = new Sse(reply, req.id);
      sse.enviar("accepted", { turn_id: turno.id, replay: true });
      await transmitirResultado(sse, r!);
      sse.fim();
      return;
    }
    if (turno && (turno.status === "processando" || turno.status === "aceito")) {
      // Reenvio durante o processamento: acompanha o turno existente sem nova geração.
      const sse = new Sse(reply, req.id);
      sse.enviar("accepted", { turn_id: turno.id, replay: true });
      sse.enviar("status", { etapa: "processando" });
      const limite = Date.now() + config.tutor.timeoutTurnoMs + 5_000;
      while (Date.now() < limite) {
        await new Promise((r) => setTimeout(r, 500));
        const atual = await db.one<{ status: string }>(`SELECT status FROM turnos WHERE id = $1`, [turno.id]);
        if (atual?.status === "concluido") {
          await transmitirResultado(sse, (await carregarResultado(turno.id))!);
          return sse.fim();
        }
        if (atual?.status === "falho") break;
      }
      sse.enviar("error", { codigo: "turno_falho", mensagem: "Não foi possível concluir esta mensagem.", retry: true });
      return sse.fim();
    }

    if (s.turma_status !== "ativa") throw erros.conflito("turma_arquivada", "Esta turma foi arquivada.");
    if (s.estado === "resolvida" || s.estado === "encerrada_sem_resolucao") {
      throw erros.conflito("sessao_encerrada", "Esta dúvida foi encerrada. Abra uma nova dúvida.");
    }

    if (!turno) {
      // Limites por aluno antes de gastar tokens (RN-16).
      const uso = await db.one<{ minuto: number; dia: number }>(
        `SELECT count(*) FILTER (WHERE tr.iniciado_em > now() - interval '1 minute')::int AS minuto,
                count(*) FILTER (WHERE tr.iniciado_em >= (date_trunc('day', now() AT TIME ZONE t.fuso) AT TIME ZONE t.fuso))::int AS dia
           FROM turnos tr JOIN sessoes se ON se.id = tr.sessao_id JOIN turmas t ON t.id = se.turma_id
          WHERE se.aluno_id = $1 AND se.turma_id = $2`,
        [s.aluno_id, s.turma_id],
      );
      if (uso!.minuto >= config.limites.mensagensPorMinuto) {
        throw erros.limite("Você enviou muitas mensagens em pouco tempo. Aguarde um minuto.", { escopo: "minuto" });
      }
      if (uso!.dia >= config.limites.mensagensPorDia) {
        throw erros.limite("Limite diário de mensagens atingido. Volte amanhã ou procure o professor.", { escopo: "dia" });
      }
      try {
        const id = uuid();
        await db.query(
          `INSERT INTO turnos (id, sessao_id, idempotency_key, payload_hash, status, request_id) VALUES ($1,$2,$3,$4,'processando',$5)`,
          [id, s.id, chave, payloadHash, req.id],
        );
        turno = { id, status: "processando", payload_hash: payloadHash, execucao: 0, erro: null };
      } catch (e) {
        if ((e as { code?: string }).code === "23505") {
          throw erros.conflito("turno_em_andamento", "Aguarde a resposta da mensagem anterior.");
        }
        throw e;
      }
    } else {
      // Turno falho: retomado com a mesma identidade lógica (nova execução).
      const r = await db
        .query<{ execucao: number }>(
          `UPDATE turnos SET status = 'processando', erro = NULL, execucao = execucao + 1, request_id = $2
            WHERE id = $1 AND status = 'falho' RETURNING execucao`,
          [turno.id, req.id],
        )
        .catch((e: { code?: string }) => {
          if (e.code === "23505") throw erros.conflito("turno_em_andamento", "Aguarde a resposta da mensagem anterior.");
          throw e;
        });
      if (!r[0]) throw erros.conflito("turno_em_andamento", "Aguarde a resposta da mensagem anterior.");
      turno = { ...turno, status: "processando", execucao: r[0].execucao };
    }

    const sse = new Sse(reply, req.id);
    sse.enviar("accepted", { turn_id: turno.id });
    const inicio = Date.now();
    try {
      const r = await comTimeout(
        executarTurno(ctx, { turnoId: turno.id, execucao: turno.execucao, sessao: s, mensagem: conteudo }, (etapa) =>
          sse.enviar("status", { etapa }),
        ),
        config.tutor.timeoutTurnoMs,
        "timeout_turno",
      );
      ctx.log.info({ request_id: req.id, turno: turno.id, tipo: r.tipo, nivel: r.mensagemTutor.nivel, ms: Date.now() - inicio });
      await transmitirResultado(sse, r);
    } catch (e) {
      const codigo =
        e instanceof ErroProvedor ? "provedor_indisponivel" : e instanceof ErroApi ? e.codigo : "erro_interno";
      ctx.log.warn({ request_id: req.id, turno: turno.id, codigo, erro: (e as Error).message, ms: Date.now() - inicio });
      await db.query(`UPDATE turnos SET status = 'falho', erro = $2 WHERE id = $1 AND status = 'processando'`, [turno.id, codigo]);
      sse.enviar("error", {
        codigo,
        mensagem:
          codigo === "provedor_indisponivel" || codigo === "timeout_turno"
            ? "O tutor está temporariamente indisponível. Sua mensagem não contou como tentativa; tente reenviar."
            : "Não foi possível processar sua mensagem. Ela não contou como tentativa; tente reenviar.",
        retry: true,
      });
    } finally {
      sse.fim();
    }
  });
}
