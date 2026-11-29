// Contas, turmas, convites, tópicos, política e conceitos (RF-01..10, RF-14, RF-17).
import type { FastifyInstance } from "fastify";
import { z } from "zod/v4";
import { config } from "../config.ts";
import type { Ctx } from "../contexto.ts";
import { ErroApi, erros, gerarCodigoConvite, normalizarCodigo, normalizarTexto, sha256, uuid } from "../lib/util.ts";
import {
  auditar,
  conferirSenha,
  COOKIE_CSRF,
  COOKIE_SESSAO,
  criarSessao,
  exigirPapel,
  exigirUsuario,
  hashSenha,
  Limitador,
  normalizarEmail,
  turmaComAcesso,
  turmaDoProfessor,
} from "./auth.ts";

const limiteLogin = new Limitador(config.limites.tentativasLoginJanela, 15 * 60_000);
const limiteLoginIp = new Limitador(50, 15 * 60_000);
const limiteConvite = new Limitador(config.limites.tentativasConviteJanela, 15 * 60_000);
// Por IP o teto é maior: uma sala inteira pode sair pelo mesmo NAT da escola.
const limiteConviteIp = new Limitador(100, 15 * 60_000);

const Registro = z.object({
  nome: z.string().trim().min(2).max(120),
  email: z.email().max(200),
  senha: z.string().min(8, "A senha precisa de pelo menos 8 caracteres.").max(200),
  papel: z.enum(["aluno", "professor"]).default("aluno"),
});
const Login = z.object({ email: z.string().max(200), senha: z.string().max(200) });
const NovaTurma = z.object({
  nome: z.string().trim().min(1).max(120),
  disciplina: z.string().trim().min(1).max(120),
  topico_inicial: z.string().trim().min(1).max(120),
  modo: z.enum(["puro", "guiado"]).default("puro"),
  n: z.number().int().min(config.tutor.nMin).max(config.tutor.nMax).default(config.tutor.nPadrao),
});
const Politica = z.object({
  modo: z.enum(["puro", "guiado"]),
  n: z.number().int().min(config.tutor.nMin).max(config.tutor.nMax),
  versao_esperada: z.number().int(),
});

export function perfil(u: { id: string; nome: string; email: string; papel: string; ficticio?: boolean }) {
  return { id: u.id, nome: u.nome, email: u.email, papel: u.papel, ficticio: u.ficticio ?? false };
}

export async function criarPolitica(
  db: Ctx["db"],
  turmaId: string,
  modo: "puro" | "guiado",
  n: number,
  autor: string | null,
): Promise<{ id: string; versao: number }> {
  const v = await db.one<{ v: number }>(`SELECT COALESCE(MAX(versao), 0)::int + 1 AS v FROM politica_versoes WHERE turma_id = $1`, [
    turmaId,
  ]);
  const id = uuid();
  await db.query(
    `INSERT INTO politica_versoes (id, turma_id, versao, modo, n, versao_prompt, versao_schema, versao_validador, criada_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, turmaId, v!.v, modo, n, config.ia.versaoPrompt, config.ia.versaoSchemaAvaliador, config.ia.versaoValidador, autor],
  );
  await db.query(`UPDATE turmas SET politica_atual_id = $2 WHERE id = $1`, [turmaId, id]);
  return { id, versao: v!.v };
}

export async function rotasIdentidade(app: FastifyInstance, ctx: Ctx) {
  const db = ctx.db;

  // ---------- Contas ----------
  app.post("/api/v1/auth/register", async (req, reply) => {
    const b = Registro.parse(req.body);
    if (b.papel === "professor" && !config.permitirCadastroProfessor) {
      throw erros.proibido("Contas de professor são concedidas pela instituição.");
    }
    const email = normalizarEmail(b.email);
    const existe = await db.one(`SELECT 1 FROM usuarios WHERE email_normalizado = $1`, [email]);
    if (existe) throw erros.conflito("email_em_uso", "Não foi possível criar a conta com esses dados.");
    const id = uuid();
    await db.query(`INSERT INTO usuarios (id, nome, email_normalizado, senha_hash, papel) VALUES ($1,$2,$3,$4,$5)`, [
      id,
      b.nome,
      email,
      await hashSenha(b.senha),
      b.papel,
    ]);
    const csrf = await criarSessao(db, reply, id);
    return reply.code(201).send({ usuario: perfil({ id, nome: b.nome, email, papel: b.papel }), csrf });
  });

  app.post("/api/v1/auth/login", async (req, reply) => {
    const b = Login.parse(req.body);
    const email = normalizarEmail(b.email);
    if (!limiteLogin.permitir(`${req.ip}|${email}`) || !limiteLoginIp.permitir(req.ip)) {
      throw erros.limite("Muitas tentativas. Aguarde alguns minutos.");
    }
    const u = await db.one<{ id: string; nome: string; papel: string; senha_hash: string; ficticio: boolean; status: string }>(
      `SELECT id, nome, papel, senha_hash, ficticio, status FROM usuarios WHERE email_normalizado = $1`,
      [email],
    );
    const ok = await conferirSenha(u?.status === "ativo" ? u.senha_hash : null, b.senha);
    // Mensagem genérica: não revela se a conta existe (RF-02).
    if (!u || !ok) throw new ErroApi(401, "credenciais_invalidas", "E-mail ou senha incorretos.");
    const csrf = await criarSessao(db, reply, u.id);
    return { usuario: perfil({ ...u, email }), csrf };
  });

  app.post("/api/v1/auth/logout", async (req, reply) => {
    const u = exigirUsuario(req);
    await db.query(`UPDATE sessoes_auth SET revogada_em = now() WHERE id = $1`, [u.sessaoId]);
    reply.clearCookie(COOKIE_SESSAO, { path: "/" }).clearCookie(COOKIE_CSRF, { path: "/" });
    return reply.code(204).send();
  });

  app.get("/api/v1/auth/me", async (req) => {
    const u = exigirUsuario(req);
    return { usuario: perfil(u), csrf: u.csrf };
  });

  // Contas fictícias só aparecem no ambiente de demonstração (RN-18).
  app.get("/api/v1/demo", async () => {
    if (config.ambiente !== "demo") return { demo: false };
    const turma = await db.one<{ convite_codigo: string }>(`SELECT convite_codigo FROM turmas WHERE demo = true ORDER BY criada_em LIMIT 1`);
    return {
      demo: true,
      ia: ctx.ia.nome,
      contas: [
        { papel: "professor", email: "professora@demo.tutor", senha: "demo-professora" },
        { papel: "aluno", email: "aluno01@demo.tutor", senha: "demo-aluno" },
      ],
      convite: turma?.convite_codigo ?? null,
    };
  });

  // ---------- Turmas ----------
  app.post("/api/v1/turmas", async (req, reply) => {
    const u = exigirPapel(req, "professor");
    const b = NovaTurma.parse(req.body);
    const id = uuid();
    const codigo = gerarCodigoConvite(b.disciplina);
    const topicoId = uuid();
    await db.tx(async (t) => {
      await t.query(
        `INSERT INTO turmas (id, nome, disciplina, professor_id, convite_codigo, convite_hash) VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, b.nome, b.disciplina, u.id, codigo, sha256(normalizarCodigo(codigo))],
      );
      await criarPolitica(t, id, b.modo, b.n, u.id);
      await t.query(`INSERT INTO topicos (id, turma_id, nome) VALUES ($1,$2,$3)`, [topicoId, id, b.topico_inicial]);
    });
    await auditar(db, req, "criar", "turma", id);
    return reply.code(201).send({ turma: await detalheTurma(id, u.id, "professor") });
  });

  app.get("/api/v1/turmas", async (req) => {
    const u = exigirUsuario(req);
    const linhas =
      u.papel === "professor"
        ? await db.query(
            `SELECT t.id, t.nome, t.disciplina, t.status, t.demo, t.criada_em,
                    CASE WHEN t.convite_ativo THEN t.convite_codigo END AS convite_codigo, t.convite_ativo,
                    (SELECT count(*)::int FROM matriculas m WHERE m.turma_id = t.id AND m.status = 'ativa') AS alunos,
                    (SELECT count(*)::int FROM topicos tp WHERE tp.turma_id = t.id AND tp.ativo) AS topicos,
                    (SELECT count(*)::int FROM atividades a WHERE a.turma_id = t.id AND a.status = 'publicada') AS atividades,
                    (SELECT count(*)::int FROM materiais mt WHERE mt.turma_id = t.id AND mt.status = 'pronto') AS materiais
               FROM turmas t WHERE t.professor_id = $1 ORDER BY (t.status = 'arquivada'), t.criada_em`,
            [u.id],
          )
        : await db.query(
            `SELECT t.id, t.nome, t.disciplina, t.status, t.demo,
                    (SELECT count(*)::int FROM atividades a JOIN topicos tp ON tp.id = a.topico_id
                      WHERE a.turma_id = t.id AND a.status = 'publicada' AND tp.ativo
                        AND NOT EXISTS (SELECT 1 FROM sessoes s WHERE s.atividade_id = a.id AND s.aluno_id = $1 AND s.estado = 'resolvida')
                    ) AS atividades_pendentes
               FROM turmas t
               JOIN matriculas m ON m.turma_id = t.id
              WHERE m.aluno_id = $1 AND m.status = 'ativa' ORDER BY (t.status = 'arquivada'), m.criada_em`,
            [u.id],
          );
    return { turmas: linhas };
  });

  async function detalheTurma(turmaId: string, _usuarioId: string, papel: "aluno" | "professor") {
    const t = await db.one<Record<string, unknown>>(
      `SELECT t.id, t.nome, t.disciplina, t.status, t.demo, t.fuso, t.convite_codigo, t.convite_ativo,
              p.id AS politica_id, p.versao AS politica_versao, p.modo, p.n
         FROM turmas t JOIN politica_versoes p ON p.id = t.politica_atual_id WHERE t.id = $1`,
      [turmaId],
    );
    const topicos = await db.query(
      `SELECT tp.id, tp.nome, tp.ativo,
              EXISTS (SELECT 1 FROM materiais m WHERE m.topico_id = tp.id AND m.status = 'pronto') AS tem_material,
              (SELECT string_agg(m.titulo, ' · ' ORDER BY m.criado_em) FROM materiais m
                WHERE m.topico_id = tp.id AND m.status = 'pronto') AS materiais
         FROM topicos tp WHERE tp.turma_id = $1 AND (tp.ativo OR $2 = 'professor') ORDER BY tp.criado_em`,
      [turmaId, papel],
    );
    const base = {
      id: t!.id,
      nome: t!.nome,
      disciplina: t!.disciplina,
      status: t!.status,
      demo: t!.demo,
      fuso: t!.fuso,
      topicos,
    };
    if (papel !== "professor") return base;
    return {
      ...base,
      convite: { codigo: t!.convite_ativo ? t!.convite_codigo : null, ativo: t!.convite_ativo },
      politica: { id: t!.politica_id, versao: t!.politica_versao, modo: t!.modo, n: t!.n },
    };
  }

  app.get<{ Params: { id: string } }>("/api/v1/turmas/:id", async (req) => {
    const u = exigirUsuario(req);
    await turmaComAcesso(db, u, uuidParam(req.params.id));
    return { turma: await detalheTurma(req.params.id, u.id, u.papel) };
  });

  app.patch<{ Params: { id: string } }>("/api/v1/turmas/:id", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const b = z.object({ nome: z.string().trim().min(1).max(120).optional(), status: z.enum(["ativa", "arquivada"]).optional() }).parse(req.body);
    await db.query(`UPDATE turmas SET nome = COALESCE($2, nome), status = COALESCE($3, status) WHERE id = $1`, [
      t.id,
      b.nome ?? null,
      b.status ?? null,
    ]);
    await auditar(db, req, b.status === "arquivada" ? "arquivar" : "editar", "turma", t.id);
    return { turma: await detalheTurma(t.id, u.id, "professor") };
  });

  app.post<{ Params: { id: string } }>("/api/v1/turmas/:id/convite", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const { acao } = z.object({ acao: z.enum(["regenerar", "desativar"]) }).parse(req.body);
    if (acao === "regenerar") {
      const codigo = gerarCodigoConvite(t.disciplina);
      await db.query(`UPDATE turmas SET convite_codigo = $2, convite_hash = $3, convite_ativo = true WHERE id = $1`, [
        t.id,
        codigo,
        sha256(normalizarCodigo(codigo)),
      ]);
      await auditar(db, req, "regenerar_convite", "turma", t.id);
      return { convite: { codigo, ativo: true } };
    }
    await db.query(`UPDATE turmas SET convite_ativo = false WHERE id = $1`, [t.id]);
    await auditar(db, req, "desativar_convite", "turma", t.id);
    return { convite: { codigo: null, ativo: false } };
  });

  app.post("/api/v1/turmas/entrar", async (req, reply) => {
    const u = exigirPapel(req, "aluno");
    const { codigo } = z.object({ codigo: z.string().trim().min(4).max(60) }).parse(req.body);
    if (!limiteConvite.permitir(`${u.id}`) || !limiteConviteIp.permitir(req.ip)) {
      throw erros.limite("Muitas tentativas de código. Aguarde alguns minutos.");
    }
    const t = await db.one<{ id: string }>(
      `SELECT id FROM turmas WHERE convite_hash = $1 AND convite_ativo AND status = 'ativa'`,
      [sha256(normalizarCodigo(codigo))],
    );
    // Código inválido não revela a turma (RF-07).
    if (!t) throw erros.naoEncontrado("Código de turma inválido ou desativado.");
    const r = await db.query(
      `INSERT INTO matriculas (turma_id, aluno_id) VALUES ($1, $2)
       ON CONFLICT (turma_id, aluno_id) DO UPDATE SET status = 'ativa'
       RETURNING (xmax = 0) AS nova`,
      [t.id, u.id],
    );
    const nova = Boolean((r[0] as { nova: boolean }).nova);
    return reply.code(nova ? 201 : 200).send({ turma: await detalheTurma(t.id, u.id, "aluno"), nova });
  });

  // ---------- Tópicos ----------
  app.post<{ Params: { id: string } }>("/api/v1/turmas/:id/topicos", async (req, reply) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const { nome } = z.object({ nome: z.string().trim().min(1).max(120) }).parse(req.body);
    const id = uuid();
    await db.query(`INSERT INTO topicos (id, turma_id, nome) VALUES ($1,$2,$3)`, [id, t.id, nome]);
    return reply.code(201).send({ topico: { id, nome, ativo: true } });
  });

  app.patch<{ Params: { id: string; topicoId: string } }>("/api/v1/turmas/:id/topicos/:topicoId", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const b = z.object({ nome: z.string().trim().min(1).max(120).optional(), ativo: z.boolean().optional() }).parse(req.body);
    const r = await db.query(
      `UPDATE topicos SET nome = COALESCE($3, nome), ativo = COALESCE($4, ativo) WHERE id = $1 AND turma_id = $2 RETURNING id, nome, ativo`,
      [uuidParam(req.params.topicoId), t.id, b.nome ?? null, b.ativo ?? null],
    );
    if (!r[0]) throw erros.naoEncontrado();
    return { topico: r[0] };
  });

  // ---------- Política pedagógica (RF-10 / RN-13) ----------
  app.patch<{ Params: { id: string } }>("/api/v1/turmas/:id/politica", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const b = Politica.parse(req.body);
    const r = await db.tx(async (tx) => {
      const atual = await tx.one<{ versao: number }>(
        `SELECT p.versao FROM turmas t JOIN politica_versoes p ON p.id = t.politica_atual_id WHERE t.id = $1 FOR UPDATE OF t`,
        [t.id],
      );
      if (atual!.versao !== b.versao_esperada) {
        throw erros.conflito("politica_conflito", "A política foi alterada por outra sessão. Recarregue.", { versao_atual: atual!.versao });
      }
      // Modo puro ignora N; guardamos o valor para quando voltar ao guiado.
      return criarPolitica(tx, t.id, b.modo, b.n, u.id);
    });
    await auditar(db, req, "alterar_politica", "turma", t.id, "ok", { modo: b.modo, n: b.n, versao: r.versao });
    return { politica: { id: r.id, versao: r.versao, modo: b.modo, n: b.n } };
  });

  // ---------- Conceitos (RF-17) ----------
  app.get<{ Params: { id: string } }>("/api/v1/turmas/:id/conceitos", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const conceitos = await db.query(
      `SELECT c.id, c.nome, c.unificado_em, c.revisado,
              COALESCE(array_agg(DISTINCT m.titulo) FILTER (WHERE m.id IS NOT NULL), '{}') AS materiais
         FROM conceitos c
         LEFT JOIN conceito_material cm ON cm.conceito_id = c.id
         LEFT JOIN materiais m ON m.id = cm.material_id AND m.status <> 'retirado'
        WHERE c.turma_id = $1 GROUP BY c.id ORDER BY c.nome`,
      [t.id],
    );
    return { conceitos };
  });

  app.patch<{ Params: { id: string; conceitoId: string } }>("/api/v1/turmas/:id/conceitos/:conceitoId", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(db, u, uuidParam(req.params.id));
    const b = z.object({ nome: z.string().trim().min(1).max(80).optional(), unificar_em: z.string().uuid().optional() }).parse(req.body);
    const cid = uuidParam(req.params.conceitoId);
    if (b.unificar_em) {
      if (b.unificar_em === cid) throw erros.validacao("Não é possível unificar um conceito com ele mesmo.");
      const alvo = await db.one(`SELECT 1 FROM conceitos WHERE id = $1 AND turma_id = $2 AND unificado_em IS NULL`, [b.unificar_em, t.id]);
      if (!alvo) throw erros.naoEncontrado();
    }
    const r = await db.query(
      `UPDATE conceitos SET nome = COALESCE($3, nome),
              nome_normalizado = CASE WHEN $3::text IS NULL THEN nome_normalizado ELSE $5 END,
              unificado_em = COALESCE($4::uuid, unificado_em), revisado = true
        WHERE id = $1 AND turma_id = $2 RETURNING id, nome, unificado_em, revisado`,
      [cid, t.id, b.nome ?? null, b.unificar_em ?? null, b.nome ? normalizarTexto(b.nome) : null],
    ).catch((e: { code?: string }) => {
      if (e.code === "23505") throw erros.conflito("conceito_duplicado", "Já existe um conceito com esse nome; use “unificar”.");
      throw e;
    });
    if (!r[0]) throw erros.naoEncontrado();
    await auditar(db, req, b.unificar_em ? "unificar_conceito" : "renomear_conceito", "conceito", cid);
    return { conceito: r[0] };
  });
}

const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** IDs malformados viram 404 (não 500) e não revelam nada. */
export function uuidParam(v: string): string {
  if (!RE_UUID.test(v)) throw erros.naoEncontrado();
  return v.toLowerCase();
}
