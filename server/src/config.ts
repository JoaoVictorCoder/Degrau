// Parâmetros explícitos (seção 25 da especificação). Todos podem ser
// sobrescritos por variável de ambiente; os valores padrão são as propostas
// da especificação v1.0 e ainda aguardam homologação.
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const RAIZ_SERVIDOR = path.resolve(here, "..");
export const RAIZ_PROJETO = path.resolve(RAIZ_SERVIDOR, "..");

function num(nome: string, padrao: number): number {
  const v = process.env[nome];
  if (v === undefined || v === "") return padrao;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Variável ${nome} inválida: ${v}`);
  return n;
}
function bool(nome: string, padrao: boolean): boolean {
  const v = process.env[nome];
  if (v === undefined || v === "") return padrao;
  return v === "1" || v.toLowerCase() === "true";
}
function str(nome: string, padrao: string): string {
  const v = process.env[nome];
  return v === undefined || v === "" ? padrao : v;
}

const ambiente = str("AMBIENTE", "demo") as "demo" | "producao" | "teste";

export const config = {
  ambiente,
  porta: num("PORT", 8787),
  host: str("HOST", "0.0.0.0"),
  // Sem DATABASE_URL usamos PGlite (PostgreSQL + pgvector embutido) em disco.
  databaseUrl: process.env.DATABASE_URL ?? "",
  dataDir: path.resolve(RAIZ_PROJETO, str("DATA_DIR", "data")),
  origensPermitidas: str("CORS_ORIGINS", "http://localhost:5173")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  cookieSeguro: bool("COOKIE_SECURE", ambiente === "producao"),
  // RN-18 / RF-01: cadastro aberto de professor só na demonstração.
  permitirCadastroProfessor: bool("PERMITIR_CADASTRO_PROFESSOR", ambiente === "demo"),

  sessao: {
    inatividadeMin: num("SESSAO_INATIVIDADE_MIN", 30),
    absolutaHoras: num("SESSAO_ABSOLUTA_HORAS", 8),
  },

  tutor: {
    nPadrao: 3,
    nMin: 1,
    nMax: 10,
    maxCaracteres: 4000,
    topK: 5,
    timeoutTurnoMs: num("TIMEOUT_TURNO_MS", 45_000),
    regeneracoes: 1,
  },

  limites: {
    mensagensPorMinuto: num("LIMITE_MSG_MINUTO", 10),
    mensagensPorDia: num("LIMITE_MSG_DIA", 100),
    // Teto de tokens por turma por dia (RNF-12). Valor monetário não aprovado
    // na fonte: configurável pelo responsável.
    tokensPorTurmaDia: num("ORCAMENTO_TOKENS_TURMA_DIA", 2_000_000),
    tentativasLoginJanela: 10,
    tentativasConviteJanela: 10,
  },

  arquivo: {
    maxBytes: num("PDF_MAX_BYTES", 20 * 1024 * 1024),
    maxPaginas: num("PDF_MAX_PAGINAS", 200),
    timeoutJobMs: num("JOB_TIMEOUT_MS", 10 * 60_000),
    tentativasJob: 3,
    pipelineVersao: "pipeline-v1",
  },

  chunker: {
    versao: "chunker-v1",
    alvoMin: 500,
    alvoMax: 800,
    sobreposicao: 100,
  },

  ia: {
    // "anthropic" quando há credencial; "mock" é o adapter determinístico
    // usado em testes e na demo sem chave (RNF-18).
    provedor: str(
      "IA_PROVEDOR",
      process.env.ANTHROPIC_API_KEY ? "anthropic" : process.env.GEMINI_API_KEY ? "gemini" : "mock",
    ) as "anthropic" | "gemini" | "mock",
    geminiModelo: str("GEMINI_MODELO", "gemini-3.5-flash-lite"),
    geminiModeloAvaliador: str("GEMINI_MODELO_AVALIADOR", "gemini-3.5-flash-lite"),
    modelo: str("IA_MODELO", "claude-opus-5-5"),
    modeloAvaliador: str("IA_MODELO_AVALIADOR", "claude-opus-5-5"),
    // Desligado por padrão quando ANTHROPIC_BASE_URL aponta para um gateway compatível.
    fallbackServidor: bool("IA_FALLBACK_SERVIDOR", !process.env.ANTHROPIC_BASE_URL),
    // Demo pública: se o provedor real falhar (ex.: cota gratuita), responde com o
    // adapter determinístico em vez de derrubar o turno.
    reservaMock: bool("IA_RESERVA_MOCK", ambiente === "demo"),
    versaoPrompt: "prompt-v2",
    versaoSchemaAvaliador: "avaliador-v1",
    versaoValidador: "validador-v1",
  },

  embeddings: {
    // "local": multilingual-e5-small via transformers.js (384 dimensões).
    // "hash": vetor lexical determinístico (testes / ambiente offline).
    provedor: str("EMBEDDINGS_PROVEDOR", "hash") as "local" | "hash",
    // Limiar calibrado por modelo (RF-19). Sobrescreva após calibrar com
    // `npm run calibrar -w server`.
    limiar: process.env.LIMIAR_SIMILARIDADE ? Number(process.env.LIMIAR_SIMILARIDADE) : undefined,
  },

  apoio: {
    janelaDias: 7,
    limiarSessoes: 3,
    nivelProfundo: 3,
  },
} as const;

export type Config = typeof config;
