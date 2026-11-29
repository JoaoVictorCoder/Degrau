// Atividades da turma e gestão dos alunos matriculados.
// O professor publica atividades ligadas a um tópico; o aluno resolve cada uma
// numa sessão do tutor (POST /sessoes com atividade_id). Acesso sempre pelo
// escopo da turma: fora dele a resposta é 404, como no resto da API (RN-02).
import type { FastifyInstance } from "fastify";
import { z } from "zod/v4";
import type { Ctx } from "../contexto.ts";
import { erros, uuid } from "../lib/util.ts";
import { auditar, exigirUsuario, turmaComAcesso, turmaDoProfessor } from "./auth.ts";
import { uuidParam } from "./rotas-identidade.ts";

const Prazo = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a data no formato AAAA-MM-DD.")
  .nullable()
  .optional();
const NovaAtividade = z.object({
  titulo: z.string().trim().min(1).max(120),
  enunciado: z.string().trim().min(1).max(4000),
  topico_id: z.string().uuid(),
  prazo: Prazo,
});
const EdicaoAtividade = z.object({
  titulo: z.string().trim().min(1).max(120).optional(),
  enunciado: z.string().trim().min(1).max(4000).optional(),
  topico_id: z.string().uuid().optional(),
  prazo: Prazo,
  status: z.enum(["publicada", "encerrada"]).optional(),
});

export type SituacaoAtividade = "nao_iniciada" | "em_andamento" | "resolvida" | "encerrada_sem_resolucao";

/** Situação do aluno numa atividade: resolvida vale mais que a última tentativa. */
export function situacaoAtividade(r: { resolvida: boolean | null; ultima_estado: string | null }): SituacaoAtividade {
  if (r.resolvida) return "resolvida";
  if (r.ultima_estado === "aberta" || r.ultima_estado === "aguardando_confirmacao") return "em_andamento";
  if (r.ultima_estado === "encerrada_sem_resolucao") return "encerrada_sem_resolucao";
  return "nao_iniciada";
}

// Agregado das sessões de UM aluno numa atividade (usado por aluno e professor).
const ESTADO_ALUNO = `
  LEFT JOIN LATERAL (
    SELECT bool_or(s.estado = 'resolvida') AS resolvida,
           (array_agg(s.id ORDER BY s.criada_em DESC))[1] AS ultima_id,
           (array_agg(s.estado ORDER BY s.criada_em DESC))[1] AS ultima_estado,
           count(s.id)::int AS sessoes,
           COALESCE(max(s.nivel_max), 0)::int AS nivel_max,
           COALESCE(sum(s.tentativas_incorretas), 0)::int AS tentativas,
           max(s.atualizada_em) AS atualizada_em,
           COALESCE(bool_or(s.simulado), false) AS simulado
      FROM sessoes s WHERE s.atividade_id = a.id AND s.aluno_id = %ALUNO%) st ON true`;

export async function rotasAtividades(app: FastifyInstance, ctx: Ctx) {
  const db = ctx.db;

  async function topicoDaTurma(turmaId: string, topicoId: string) {
    const t = await db.one(`SELECT 1 FROM topicos WHERE id = $1 AND turma_id = $2`, [topicoId, turmaId]);
    if (!t) throw erros.validacao("Escolha um tópico desta turma.");
  }

  // ---------- Atividades ----------
  app.get<{ Params: { id: string } }>("/api/v1/turmas/:id/atividades", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaComAcesso(db, u, uuidParam(req.params.id));
    if (u.papel === "aluno") {
      const linhas = await db.query<Record<string, unknown> & { resolvida: boolean | null; ultima_estado: string | null }>(
        `SELECT a.id, a.titulo, a.enunciado, a.prazo::text AS prazo, a.status, a.topico_id, tp.nome AS topico,
                EXISTS (SELECT 1 FROM materiais m WHERE m.topico_id = a.topico_id AND m.status = 'pronto') AS tem_material,
                st.resolvida, st.ultima_id, st.ultima_estado, st.sessoes
           FROM atividades a JOIN topicos tp ON tp.id = a.topico_id
           ${ESTADO_ALUNO.replace("%ALUNO%", "$2")}
          WHERE a.turma_id = $1 AND tp.ativo AND (a.status = 'publicada' OR st.sessoes > 0)
          ORDER BY a.prazo NULLS LAST, a.criada_em`,
        [t.id, u.id],
      );
      return {
        atividades: linhas.map(({ resolvida, ultima_estado, ultima_id, sessoes, ...a }) => ({
          ...a,
          situacao: situacaoAtividade({ resolvida, ultima_estado }),
          // Só devolve a sessão para retomar quando ela ainda está em andamento.
          sessao_id: ultima_estado === "aberta" || ultima_estado === "aguardando_confirmacao" ? ultima_id : null,
          sessoes,
        })),
      };
    }
    const linhas = await db.query(
      `SELECT a.id, a.titulo, a.enunciado, a.prazo::text AS prazo, a.status, a.topico_id, tp.nome AS topico, a.criada_em,
              (SELECT count(*)::int FROM matriculas m WHERE m.turma_id = a.turma_id AND m.status = 'ativa') AS alunos,
              count(DISTINCT s.aluno_id)::int AS iniciaram,
              count(DISTINCT s.aluno_id) FILTER (WHERE s.estado = 'resolvida')::int AS resolveram,
              COALESCE(bool_or(s.simulado), false) AS inclui_simulados
         FROM atividades a JOIN topicos tp ON tp.id = a.topico_id
         LEFT JOIN sessoes s ON s.atividade_id = a.id
               AND EXISTS (SELECT 1 FROM matriculas m WHERE m.turma_id = s.turma_id AND m.aluno_id = s.aluno_id AND m.status = 'ativa')
        WHERE a.turma_id = $1
        GROUP BY a.id, tp.nome
        ORDER BY (a.status = 'encerrada'), a.prazo NULLS LAST, a.criada_em`,
      [t.id],
    );
    return { atividades: linhas };
  });

  app.post<{ Params: { id: string } }>("/api/v1/turmas/:id/atividades", async (req, reply) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const b = NovaAtividade.parse(req.body);
    await topicoDaTurma(t.id, b.topico_id);
    const id = uuid();
    await db.query(
      `INSERT INTO atividades (id, turma_id, topico_id, titulo, enunciado, prazo, criada_por) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, t.id, b.topico_id, b.titulo, b.enunciado, b.prazo ?? null, u.id],
    );
    await auditar(db, req, "criar", "atividade", id);
    return reply.code(201).send({ atividade: { id, ...b, prazo: b.prazo ?? null, status: "publicada" } });
  });

  app.patch<{ Params: { id: string; atividadeId: string } }>("/api/v1/turmas/:id/atividades/:atividadeId", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const b = EdicaoAtividade.parse(req.body);
    if (b.topico_id) await topicoDaTurma(t.id, b.topico_id);
    const r = await db.query(
      `UPDATE atividades SET titulo = COALESCE($3, titulo), enunciado = COALESCE($4, enunciado),
              topico_id = COALESCE($5::uuid, topico_id), status = COALESCE($6, status),
              prazo = CASE WHEN $7 THEN $8::date ELSE prazo END
        WHERE id = $1 AND turma_id = $2
        RETURNING id, titulo, enunciado, topico_id, prazo::text AS prazo, status`,
      [
        uuidParam(req.params.atividadeId),
        t.id,
        b.titulo ?? null,
        b.enunciado ?? null,
        b.topico_id ?? null,
        b.status ?? null,
        b.prazo !== undefined,
        b.prazo ?? null,
      ],
    );
    if (!r[0]) throw erros.naoEncontrado();
    await auditar(db, req, b.status === "encerrada" ? "encerrar" : "editar", "atividade", req.params.atividadeId);
    return { atividade: r[0] };
  });

  app.get<{ Params: { id: string; atividadeId: string } }>("/api/v1/turmas/:id/atividades/:atividadeId/alunos", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const aid = uuidParam(req.params.atividadeId);
    const a = await db.one(`SELECT 1 FROM atividades WHERE id = $1 AND turma_id = $2`, [aid, t.id]);
    if (!a) throw erros.naoEncontrado();
    const linhas = await db.query<Record<string, unknown> & { resolvida: boolean | null; ultima_estado: string | null }>(
      `SELECT u.id, u.nome, st.resolvida, st.ultima_estado, st.sessoes, st.nivel_max, st.tentativas, st.atualizada_em, st.simulado
         FROM matriculas m JOIN usuarios u ON u.id = m.aluno_id
         CROSS JOIN (SELECT $2::uuid AS id) a
         ${ESTADO_ALUNO.replace("%ALUNO%", "m.aluno_id")}
        WHERE m.turma_id = $1 AND m.status = 'ativa'
        ORDER BY u.nome`,
      [t.id, aid],
    );
    return {
      alunos: linhas.map(({ resolvida, ultima_estado, ...l }) => ({ ...l, situacao: situacaoAtividade({ resolvida, ultima_estado }) })),
    };
  });

  // ---------- Alunos da turma ----------
  app.get<{ Params: { id: string } }>("/api/v1/turmas/:id/alunos", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const alunos = await db.query(
      `SELECT u.id, u.nome, u.email_normalizado AS email, m.criada_em AS entrou_em,
              count(s.id)::int AS sessoes,
              count(s.id) FILTER (WHERE s.estado = 'resolvida')::int AS resolvidas,
              count(DISTINCT s.atividade_id)::int AS atividades,
              max(s.atualizada_em) AS ultima_atividade
         FROM matriculas m JOIN usuarios u ON u.id = m.aluno_id
         LEFT JOIN sessoes s ON s.turma_id = m.turma_id AND s.aluno_id = m.aluno_id
        WHERE m.turma_id = $1 AND m.status = 'ativa'
        GROUP BY u.id, m.criada_em
        ORDER BY u.nome`,
      [t.id],
    );
    return { alunos };
  });

  // Remove o aluno da turma (matrícula inativa). O histórico fica preservado e
  // ele pode voltar com o código de convite, se o professor quiser.
  app.delete<{ Params: { id: string; alunoId: string } }>("/api/v1/turmas/:id/alunos/:alunoId", async (req, reply) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const r = await db.query(
      `UPDATE matriculas SET status = 'inativa' WHERE turma_id = $1 AND aluno_id = $2 AND status = 'ativa' RETURNING aluno_id`,
      [t.id, uuidParam(req.params.alunoId)],
    );
    if (!r[0]) throw erros.naoEncontrado();
    await auditar(db, req, "remover_aluno", "turma", t.id);
    return reply.code(204).send();
  });
}
