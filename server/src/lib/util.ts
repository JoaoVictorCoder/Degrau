import crypto from "node:crypto";

/** Erro de domínio com código estável (contrato {codigo, mensagem, request_id, detalhes_seguro}). */
export class ErroApi extends Error {
  readonly status: number;
  readonly codigo: string;
  readonly detalhes?: Record<string, unknown>;
  constructor(status: number, codigo: string, mensagem: string, detalhes?: Record<string, unknown>) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
    this.detalhes = detalhes;
  }
}

export const erros = {
  naoAutenticado: () => new ErroApi(401, "nao_autenticado", "Sessão ausente ou expirada."),
  proibido: (msg = "Você não tem permissão para esta ação.") => new ErroApi(403, "proibido", msg),
  // Recurso fora do escopo é indistinguível de recurso inexistente (RN-02).
  naoEncontrado: (msg = "Recurso não encontrado.") => new ErroApi(404, "nao_encontrado", msg),
  conflito: (codigo: string, msg: string, detalhes?: Record<string, unknown>) =>
    new ErroApi(409, codigo, msg, detalhes),
  validacao: (msg: string, detalhes?: Record<string, unknown>) =>
    new ErroApi(422, "validacao", msg, detalhes),
  limite: (msg: string, detalhes?: Record<string, unknown>) => new ErroApi(429, "limite", msg, detalhes),
};

export const uuid = (): string => crypto.randomUUID();

export function sha256(dados: string | Buffer): string {
  return crypto.createHash("sha256").update(dados).digest("hex");
}

export function tokenAleatorio(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

const BASE32 = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // sem 0/O/1/I/L ambíguos

/**
 * Código de convite com prefixo legível + 16 símbolos aleatórios de um
 * alfabeto de 31 (≈79 bits) + 1 símbolo extra => ≥ 80 bits (RN-03).
 */
export function gerarCodigoConvite(disciplina: string): string {
  const prefixo =
    removerAcentos(disciplina).toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3).padEnd(3, "X") || "TUR";
  const simbolos: string[] = [];
  const bytes = crypto.randomBytes(17);
  for (let i = 0; i < 17; i++) simbolos.push(BASE32[bytes[i]! % BASE32.length]!);
  const s = simbolos.join("");
  return `${prefixo}-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}-${s.slice(12, 17)}`;
}

export function normalizarCodigo(codigo: string): string {
  return codigo.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function removerAcentos(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** Normalização usada em FAQ e conceitos: minúsculas, sem acento/pontuação, espaços únicos. */
export function normalizarTexto(s: string): string {
  return removerAcentos(s.toLowerCase())
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Remove dados identificáveis óbvios antes de exibir exemplos no painel (RF-36). */
export function anonimizar(s: string): string {
  return s
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[e-mail]")
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, "[documento]")
    .replace(/\(?\d{2}\)?\s?9?\d{4}-?\d{4}\b/g, "[telefone]")
    .replace(/\b(meu nome é|me chamo|sou o|sou a)\s+\p{Lu}[\p{L}]+(\s+\p{Lu}[\p{L}]+)*/giu, "$1 [nome]")
    .slice(0, 240);
}

/** Estimativa de tokens (≈4 caracteres/token em português). Versionada com o chunker. */
export function estimarTokens(s: string): number {
  return Math.max(1, Math.ceil(s.length / 4));
}

export function agora(): Date {
  return new Date();
}

export function dormir(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function comTimeout<T>(p: Promise<T>, ms: number, codigo = "timeout"): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_, rej) => {
      t = setTimeout(() => rej(new ErroApi(504, codigo, "Tempo limite excedido.")), ms);
    }),
  ]);
}
