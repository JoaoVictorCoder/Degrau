// Motor de política socrática (RN-07..RN-12, RF-24/26/27). Função pura:
// o nível é decidido SOMENTE aqui, no backend, nunca pelo cliente nem pelo LLM.
import type { Analise } from "../ai/tipos.ts";

export type EstadoSessao = "aberta" | "aguardando_confirmacao" | "resolvida" | "encerrada_sem_resolucao";

export interface Politica {
  modo: "puro" | "guiado";
  n: number;
}

export interface SituacaoSessao {
  nivel: number;
  nivelMax: number;
  tentativas: number;
  estado: EstadoSessao;
}

export interface Decisao extends SituacaoSessao {
  contouTentativa: boolean;
  motivo: string;
}

/** Uma mensagem só conta como tentativa válida se for resposta pedagógica avaliada como incorreta (RN-08). */
export function ehTentativaValida(analise: Analise | null, primeiraMensagem: boolean): boolean {
  if (primeiraMensagem || !analise) return false;
  return analise.categoria === "resposta" && analise.entendeu === false && !analise.pediu_resposta;
}

export function decidirNivel(
  s: SituacaoSessao,
  politica: Politica,
  analise: Analise | null,
  opts: { primeiraMensagem: boolean },
): Decisao {
  const base: Decisao = { ...s, contouTentativa: false, motivo: "" };

  if (opts.primeiraMensagem) {
    return { ...base, motivo: "Pergunta inicial do aluno: o tutor investiga no nível atual; não conta tentativa." };
  }
  if (!analise) {
    // RN-12: desconhecido não é erro — não eleva nível nem conta tentativa.
    return { ...base, motivo: "Análise inconclusiva: nível e tentativas mantidos." };
  }
  if (analise.pediu_resposta || analise.categoria === "pedido_resposta") {
    return { ...base, motivo: "Pedido de resposta: não eleva o nível (RN-08)." };
  }
  if (analise.categoria !== "resposta") {
    return { ...base, motivo: `Mensagem da categoria "${analise.categoria}": não conta tentativa.` };
  }
  if (analise.entendeu === true) {
    return {
      ...base,
      estado: "aguardando_confirmacao",
      motivo: "Compreensão inferida: aguardar confirmação explícita do aluno (RN-11).",
    };
  }
  if (analise.entendeu === null) {
    return { ...base, motivo: "Resposta inconclusiva: nível mantido (RN-12)." };
  }

  // Tentativa incorreta válida.
  const tentativas = s.tentativas + 1;
  let nivel: number;
  let motivo: string;
  if (politica.modo === "guiado" && tentativas >= politica.n) {
    nivel = 4; // RN-09: exceção guiada após N tentativas incorretas válidas.
    motivo = `Tentativa incorreta nº ${tentativas} atingiu N=${politica.n}: resolução guiada liberada.`;
  } else {
    nivel = s.nivel >= 4 ? 4 : Math.min(s.nivel + 1, 3); // RN-07: no máximo +1 até 3.
    motivo =
      nivel > s.nivel
        ? `Tentativa incorreta nº ${tentativas}: pista sobe para o nível ${nivel}.`
        : `Tentativa incorreta nº ${tentativas}: nível ${nivel} é o máximo ${politica.modo === "puro" ? "no modo puro" : "antes da liberação"}.`;
  }
  return {
    nivel,
    nivelMax: Math.max(s.nivelMax, nivel),
    tentativas,
    estado: "aberta",
    contouTentativa: true,
    motivo,
  };
}

/** Transições de conclusão (RF-32 / RN-11). */
export function concluir(
  estado: EstadoSessao,
  acao: "confirmar_resolucao" | "encerrar",
): { estado: EstadoSessao } | { erro: string } {
  if (estado === "resolvida" || estado === "encerrada_sem_resolucao") {
    return { erro: "A sessão já foi encerrada." };
  }
  if (acao === "confirmar_resolucao") {
    if (estado !== "aguardando_confirmacao") {
      return { erro: "Só é possível confirmar a resolução depois que o tutor reconhecer sua compreensão." };
    }
    return { estado: "resolvida" };
  }
  return { estado: "encerrada_sem_resolucao" };
}
