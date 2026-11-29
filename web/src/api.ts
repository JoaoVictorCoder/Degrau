// Cliente da API v1. Sessão por cookie HttpOnly; o token CSRF (double submit)
// vem do cookie ts_csrf e vai no cabeçalho X-CSRF-Token em toda mutação.

export class ErroApi extends Error {
  status: number;
  codigo: string;
  requestId?: string;
  constructor(status: number, codigo: string, mensagem: string, requestId?: string) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
    this.requestId = requestId;
  }
}

function csrf(): string {
  const m = document.cookie.match(/(?:^|; )ts_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]!) : "";
}

async function tratar<T>(r: Response): Promise<T> {
  if (r.status === 204) return undefined as T;
  const tipo = r.headers.get("content-type") ?? "";
  const corpo = tipo.includes("json") ? await r.json() : null;
  if (!r.ok) {
    const campo = corpo?.detalhes_seguro?.campos?.[0]?.mensagem;
    throw new ErroApi(
      r.status,
      corpo?.codigo ?? "erro",
      campo ? `${corpo.mensagem} ${campo}` : (corpo?.mensagem ?? "Não foi possível concluir a ação."),
      corpo?.request_id,
    );
  }
  return corpo as T;
}

export async function api<T = unknown>(caminho: string, opts: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  const method = opts.method ?? (opts.body || opts.form ? "POST" : "GET");
  const headers: Record<string, string> = {};
  if (method !== "GET") headers["x-csrf-token"] = csrf();
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  let r: Response;
  try {
    r = await fetch(`/api/v1${caminho}`, {
      method,
      headers,
      credentials: "same-origin",
      body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    });
  } catch {
    throw new ErroApi(0, "rede", "Sem conexão com o servidor. Verifique sua internet e tente de novo.");
  }
  return tratar<T>(r);
}

export interface EventoTurno {
  evento: "accepted" | "status" | "delta" | "references" | "done" | "error" | "heartbeat";
  dados: any;
}

/**
 * Envia uma mensagem e lê o stream SSE via fetch (POST). O texto só chega
 * depois de validado no servidor; aqui apenas exibimos o que foi aprovado.
 */
export async function enviarMensagem(
  sessaoId: string,
  conteudo: string,
  chave: string,
  aoEvento: (e: EventoTurno) => void,
): Promise<void> {
  let r: Response;
  try {
    r = await fetch(`/api/v1/sessoes/${sessaoId}/mensagens`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-csrf-token": csrf(), "idempotency-key": chave },
      body: JSON.stringify({ conteudo }),
    });
  } catch {
    throw new ErroApi(0, "rede", "Conexão perdida. Sua mensagem pode ser reenviada com segurança.");
  }
  if (!r.ok || !r.body) await tratar(r);
  const leitor = r.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await leitor.read();
    if (done) break;
    buffer += value;
    let i: number;
    while ((i = buffer.indexOf("\n\n")) >= 0) {
      const bloco = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      const ev = bloco.match(/^event: (.*)$/m)?.[1];
      const dados = bloco.match(/^data: (.*)$/m)?.[1];
      if (ev && dados) aoEvento({ evento: ev as EventoTurno["evento"], dados: JSON.parse(dados) });
    }
  }
}

// ---------- Tipos de resposta ----------
export interface Usuario {
  id: string;
  nome: string;
  email: string;
  papel: "aluno" | "professor";
  ficticio: boolean;
}
export interface TopicoResumo {
  id: string;
  nome: string;
  ativo: boolean;
  tem_material: boolean;
  materiais: string | null;
}
export interface Turma {
  id: string;
  nome: string;
  disciplina: string;
  status: "ativa" | "arquivada";
  demo: boolean;
  fuso: string;
  topicos: TopicoResumo[];
  convite?: { codigo: string | null; ativo: boolean };
  politica?: { id: string; versao: number; modo: "puro" | "guiado"; n: number };
}
export interface Citacao {
  ref: string;
  material_id: string;
  titulo: string;
  pagina: number;
  trecho: string;
  versao: number;
  retirado?: boolean;
}
export interface Mensagem {
  id: string;
  autor: "aluno" | "tutor";
  conteudo: string;
  pergunta: string | null;
  nivel: number | null;
  tipo: string;
  criada_em: string;
  citacoes: Citacao[];
}
export type EstadoSessao = "aberta" | "aguardando_confirmacao" | "resolvida" | "encerrada_sem_resolucao";
export interface SessaoDetalhe {
  id: string;
  turma_id: string;
  topico_id: string;
  topico: string;
  nivel: number;
  tentativas: number;
  estado: EstadoSessao;
  pergunta_inicial: string | null;
  criada_em: string;
  versao: number;
  materiais: string | null;
  politica: { modo: "puro" | "guiado"; n: number; versao: number };
  mensagens: Mensagem[];
}
export interface SessaoResumo {
  id: string;
  topico_id: string;
  topico: string;
  estado: EstadoSessao;
  nivel: number;
  pergunta_inicial: string | null;
  criada_em: string;
  atualizada_em: string;
}
export interface Material {
  id: string;
  titulo: string;
  versao: number;
  status: "recebido" | "processando" | "pronto" | "erro" | "retirado";
  etapa: string | null;
  paginas: number | null;
  erro_mensagem: string | null;
  topico_id: string;
  topico: string;
  chunks: number;
  conceitos: string[];
  criado_em: string;
}
export interface Relatorio {
  periodo: { inicio: string; fim: string; fuso: string };
  dados: "simulados" | "reais";
  disponivel: { simulados: boolean; reais: boolean };
  atualizado_em: string;
  resumo: { sessoes: number; resolvidas: number; pct_resolvidas: number | null; alunos_ativos: number; alunos_em_apoio: number };
  cobertura: { avaliaveis: number; conhecidas: number; desconhecidas: number; pct: number | null };
  conceitos: { id: string; nome: string; falsas: number; verdadeiras: number; desconhecidas: number; n: number; pct_dificuldade: number | null; alunos: number }[];
  faq: { conceito: string | null; exemplo: string; alunos: number; mensagens: number }[];
  apoio: { aluno_id: string; nome: string; motivo: string; sem_resolucao: number; profundas: number; sessoes: number }[];
  insight: { texto: string; fonte: string } | null;
}
