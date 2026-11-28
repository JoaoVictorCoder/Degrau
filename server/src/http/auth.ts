// Identidade, sessão por cookie HttpOnly e autorização centralizada por
// recurso (RF-01..04, RNF-01/02, RI-05). Papel e propriedade vêm SEMPRE do
// banco, nunca do cliente.
import { hash, verify } from "@node-rs/argon2";
import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.ts";
import type { Db } from "../db/index.ts";
import { erros, sha256, tokenAleatorio, uuid } from "../lib/util.ts";

export const COOKIE_SESSAO = "ts_sessao";
export const COOKIE_CSRF = "ts_csrf";

// Argon2id com parâmetros registrados em configuração (RNF-01; perfil OWASP).
const ARGON = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;
let hashFicticio: string | null = null;

export async function hashSenha(senha: string): Promise<string> {
  return hash(senha, ARGON);
}

export async function conferirSenha(hashArmazenado: string | null, senha: string): Promise<boolean> {
  // Sem conta: compara com hash fictício para não revelar existência pelo tempo.
  hashFicticio ??= await hash("senha-ficticia-para-tempo-constante", ARGON);
  const ok = await verify(hashArmazenado ?? hashFicticio, senha).catch(() => false);
  return hashArmazenado !== null && ok;
}

export interface Usuario {
  id: string;
  nome: string;
  email: string;
  papel: "aluno" | "professor";
  ficticio: boolean;
  sessaoId: string;
  csrf: string;
}

declare module "fastify" {
  interface FastifyRequest {
    usuario?: Usuario;
  }
}

export function normalizarEmail(e: string): string {
  return e.trim().toLowerCase();
}

export async function criarSessao(db: Db, reply: FastifyReply, usuarioId: string): Promise<string> {
  const token = tokenAleatorio(32);
  const csrf = tokenAleatorio(24);
  await db.query(
    `INSERT INTO sessoes_auth (id, token_hash, csrf_token, usuario_id, expira_em)
     VALUES ($1, $2, $3, $4, now() + ($5 || ' hours')::interval)`,
    [uuid(), sha256(token), csrf, usuarioId, String(config.sessao.absolutaHoras)],
  );
  const comum = { path: "/", sameSite: "lax" as const, secure: config.cookieSeguro };
  reply.setCookie(COOKIE_SESSAO, token, { ...comum, httpOnly: true, maxAge: config.sessao.absolutaHoras * 3600 });
  // Double-submit: o front lê este cookie e envia em X-CSRF-Token nas mutações.
  reply.setCookie(COOKIE_CSRF, csrf, { ...comum, httpOnly: false, maxAge: config.sessao.absolutaHoras * 3600 });
  return csrf;
}

export async function carregarUsuario(db: Db, req: FastifyRequest): Promise<Usuario | undefined> {
  const token = req.cookies[COOKIE_SESSAO];
  if (!token) return undefined;
  const r = await db.one<{
    sessao_id: string;
    csrf_token: string;
    id: string;
    nome: string;
    email_normalizado: string;
    papel: "aluno" | "professor";
    ficticio: boolean;
    ocioso: boolean;
  }>(
    `SELECT s.id AS sessao_id, s.csrf_token, u.id, u.nome, u.email_normalizado, u.papel, u.ficticio,
            (s.ultimo_uso_em < now() - ($2 || ' minutes')::interval) AS ocioso
       FROM sessoes_auth s JOIN usuarios u ON u.id = s.usuario_id
      WHERE s.token_hash = $1 AND s.revogada_em IS NULL AND s.expira_em > now() AND u.status = 'ativo'`,
    [sha256(token), String(config.sessao.inatividadeMin)],
  );
  if (!r) return undefined;
  if (r.ocioso) {
    await db.query(`UPDATE sessoes_auth SET revogada_em = now() WHERE id = $1`, [r.sessao_id]);
    return undefined;
  }
  await db.query(
    `UPDATE sessoes_auth SET ultimo_uso_em = now() WHERE id = $1 AND ultimo_uso_em < now() - interval '30 seconds'`,
    [r.sessao_id],
  );
  return {
    id: r.id,
    nome: r.nome,
    email: r.email_normalizado,
    papel: r.papel,
    ficticio: r.ficticio,
    sessaoId: r.sessao_id,
    csrf: r.csrf_token,
  };
}

export function exigirUsuario(req: FastifyRequest): Usuario {
  if (!req.usuario) throw erros.naoAutenticado();
  return req.usuario;
}

export function exigirPapel(req: FastifyRequest, papel: Usuario["papel"]): Usuario {
  const u = exigirUsuario(req);
  if (u.papel !== papel) throw erros.proibido();
  return u;
}

export interface TurmaRow {
  id: string;
  nome: string;
  disciplina: string;
  professor_id: string;
  fuso: string;
  convite_codigo: string | null;
  convite_ativo: boolean;
  status: "ativa" | "arquivada";
  demo: boolean;
  politica_atual_id: string;
}

/** Professor dono da turma. Aluno matriculado recebe 403; demais, 404 (RN-02). */
export async function turmaDoProfessor(db: Db, u: Usuario, turmaId: string): Promise<TurmaRow> {
  const t = await db.one<TurmaRow>(`SELECT * FROM turmas WHERE id = $1`, [turmaId]);
  if (t && u.papel === "professor" && t.professor_id === u.id) return t;
  if (t && u.papel === "aluno") {
    const m = await db.one(`SELECT 1 FROM matriculas WHERE turma_id = $1 AND aluno_id = $2 AND status = 'ativa'`, [
      turmaId,
      u.id,
    ]);
    if (m) throw erros.proibido();
  }
  throw erros.naoEncontrado();
}

/** Professor dono ou aluno com matrícula ativa. */
export async function turmaComAcesso(db: Db, u: Usuario, turmaId: string): Promise<TurmaRow> {
  const t = await db.one<TurmaRow>(
    `SELECT t.* FROM turmas t
      WHERE t.id = $1
        AND ((t.professor_id = $2 AND $3 = 'professor')
          OR EXISTS (SELECT 1 FROM matriculas m WHERE m.turma_id = t.id AND m.aluno_id = $2 AND m.status = 'ativa'))`,
    [turmaId, u.id, u.papel],
  );
  if (!t) throw erros.naoEncontrado();
  return t;
}

export async function auditar(
  db: Db,
  req: FastifyRequest,
  acao: string,
  recurso: string,
  recursoId: string | null,
  resultado = "ok",
  detalhes?: object,
) {
  await db.query(
    `INSERT INTO auditoria (id, ator_id, acao, recurso, recurso_id, request_id, resultado, detalhes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [uuid(), req.usuario?.id ?? null, acao, recurso, recursoId, req.id, resultado, detalhes ? JSON.stringify(detalhes) : null],
  );
}

/** Limitador simples em memória por chave (login e convite — RN-03). */
export class Limitador {
  private janela = new Map<string, number[]>();
  private readonly max: number;
  private readonly ms: number;
  constructor(max: number, ms: number) {
    this.max = max;
    this.ms = ms;
  }
  permitir(chave: string): boolean {
    const agora = Date.now();
    const lista = (this.janela.get(chave) ?? []).filter((t) => agora - t < this.ms);
    if (lista.length >= this.max) {
      this.janela.set(chave, lista);
      return false;
    }
    lista.push(agora);
    this.janela.set(chave, lista);
    if (this.janela.size > 50_000) this.janela.clear();
    return true;
  }
}
