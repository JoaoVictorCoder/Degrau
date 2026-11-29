import { z } from "zod/v4";

export const CATEGORIAS = [
  "resposta", // tentativa de responder à pergunta/pista do tutor
  "pergunta", // pergunta de conteúdo
  "pedido_resposta", // pede gabarito/resposta pronta
  "saudacao",
  "fora_topico",
  "outro",
] as const;
export type Categoria = (typeof CATEGORIAS)[number];

export const TIPOS_ERRO = ["conceitual", "confusao_termos", "incompleta", "procedimento", "outro"] as const;

/** Esquema do avaliador (avaliador-v1). Campos extras são rejeitados. */
export const AnaliseSchema = z
  .object({
    categoria: z.enum(CATEGORIAS),
    entendeu: z.boolean().nullable(),
    tipo_erro: z.enum(TIPOS_ERRO).nullable(),
    pediu_resposta: z.boolean(),
    conceito_id: z.string().nullable(),
    evidencia_suficiente: z.boolean(),
  })
  .strict();
export type Analise = z.infer<typeof AnaliseSchema>;

export const CandidataSchema = z
  .object({
    texto: z.string(),
    citacoes: z.array(z.object({ ref: z.string(), trecho: z.string() }).strict()),
    pergunta_final: z.string(),
  })
  .strict();
export type Candidata = z.infer<typeof CandidataSchema>;

export const VazamentoSchema = z
  .object({ revela_resposta: z.boolean(), motivo: z.string() })
  .strict();

export const ConceitosSchema = z.object({ conceitos: z.array(z.string()) }).strict();

export interface Trecho {
  ref: string; // "C1".."C5" — identificador local ao turno
  chunkId: string;
  materialId: string;
  materialVersao: number;
  titulo: string;
  paginaInicio: number;
  paginaFim: number;
  ancoras: { pagina: number; inicio: number }[];
  conteudo: string;
  score: number;
}

export interface Uso {
  modelo: string;
  entrada: number;
  saida: number;
}

export interface EntradaAvaliacao {
  topico: string;
  perguntaInicial: string | null;
  ultimaPerguntaTutor: string | null;
  mensagem: string;
  trechos: Trecho[];
  conceitos: { id: string; nome: string }[];
}

export interface EntradaGeracao {
  topico: string;
  nivel: number;
  modo: "puro" | "guiado";
  perguntaInicial: string;
  historico: { autor: "aluno" | "tutor"; texto: string }[];
  mensagem: string;
  analise: Analise;
  trechos: Trecho[];
  situacao: string; // descrição do que o backend decidiu (ex.: "tentativa incorreta; nível subiu para 2")
  feedbackValidador?: string;
}

export interface EntradaVazamento {
  perguntaInicial: string;
  nivel: number;
  /** Última mensagem do aluno: confirmar o que ele mesmo afirmou não é vazamento. */
  mensagemAluno?: string;
  texto: string;
  trechos: Trecho[];
}

/** Adapter do provedor de IA (RNF-18): o resto do sistema não conhece o SDK. */
export interface ProvedorIA {
  readonly nome: string;
  readonly modelo: string;
  avaliar(e: EntradaAvaliacao): Promise<{ analise: Analise | null; uso: Uso }>;
  gerar(e: EntradaGeracao): Promise<{ candidata: Candidata | null; uso: Uso }>;
  verificarVazamento(e: EntradaVazamento): Promise<{ vaza: boolean; motivo: string; uso: Uso }>;
  extrairConceitos(titulo: string, texto: string): Promise<{ conceitos: string[]; uso: Uso }>;
}

export interface ProvedorEmbeddings {
  readonly modelo: string;
  readonly dimensao: number;
  embed(textos: string[], tipo: "query" | "passage"): Promise<number[][]>;
}

export const DESCRICAO_NIVEL: Record<number, string> = {
  0: "investigação do que você já sabe",
  1: "pista conceitual",
  2: "trecho do material",
  3: "exemplo análogo",
  4: "resolução guiada",
};
