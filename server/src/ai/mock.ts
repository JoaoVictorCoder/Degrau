// Adapter determinístico do provedor de IA (RNF-18). Usado nos testes e na
// demonstração sem chave de API. Não usa conhecimento externo: todo conteúdo
// vem dos trechos recuperados.
import { normalizarTexto } from "../lib/util.ts";
import type { Analise, Candidata, EntradaGeracao, ProvedorIA, Trecho, Uso } from "./tipos.ts";

const STOP = new Set(
  "a o as os um uma uns umas de do da dos das em no na nos nas por pelo pela para pra com sem que se e ou mas como mais menos muito muita ja nao sim eu voce ele ela isso esse essa este esta aqui ali la entao quando onde qual quais porque acho sei sobre ao aos tem ter ser sao foi era sua seu suas seus minha meu nesse nessa nisso dele dela tambem ainda so pode fase".split(
    " ",
  ),
);

export function palavrasConteudo(s: string): string[] {
  return normalizarTexto(s)
    .split(" ")
    .filter((w) => w.length > 3 && !STOP.has(w));
}

const uso = (): Uso => ({ modelo: "mock-v1", entrada: 0, saida: 0 });

const RE_PEDIDO =
  /\b(qual (e|eh) a resposta|me (de|da|diz|fala|passa|conta) a resposta|resposta (certa|correta|final)|gabarito|resolve (pra|para) mim|so a resposta|qual a resposta)\b/;
const RE_SAUDACAO = /^(oi+|ola|bom dia|boa tarde|boa noite|obrigad[oa]|valeu|tudo bem)\b/;

function frasePrincipal(t: Trecho, chave: string[]): string {
  const frases = t.conteudo
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .filter((f) => f.length > 25);
  let melhor = frases[0] ?? t.conteudo.slice(0, 180);
  let melhorScore = -1;
  for (const f of frases) {
    const n = normalizarTexto(f);
    const score = chave.filter((k) => n.includes(k)).length;
    if (score > melhorScore) {
      melhor = f;
      melhorScore = score;
    }
  }
  return melhor.length > 200 ? melhor.slice(0, 197).replace(/\s+\S*$/, "") : melhor;
}

export class ProvedorMock implements ProvedorIA {
  readonly nome = "mock";
  readonly modelo = "mock-v1";

  async avaliar(e: Parameters<ProvedorIA["avaliar"]>[0]): Promise<{ analise: Analise | null; uso: Uso }> {
    const n = normalizarTexto(e.mensagem);
    const conceitoDaMensagem = e.conceitos.find((c) => n.includes(normalizarTexto(c.nome)));
    const textoTrechos = normalizarTexto(e.trechos.slice(0, 2).map((t) => t.conteudo).join(" "));
    const conceitoDoTrecho = e.conceitos
      .map((c) => ({ c, k: textoTrechos.split(normalizarTexto(c.nome)).length - 1 }))
      .sort((a, b) => b.k - a.k)[0];
    const conceito_id =
      conceitoDaMensagem?.id ?? (conceitoDoTrecho && conceitoDoTrecho.k > 0 ? conceitoDoTrecho.c.id : null);
    const base = { conceito_id, evidencia_suficiente: e.trechos.length > 0, tipo_erro: null };

    let analise: Analise;
    if (RE_PEDIDO.test(n)) {
      analise = { ...base, categoria: "pedido_resposta", entendeu: null, pediu_resposta: true };
    } else if (RE_SAUDACAO.test(n) && n.split(" ").length <= 4) {
      analise = { ...base, categoria: "saudacao", entendeu: null, pediu_resposta: false };
    } else if (!e.ultimaPerguntaTutor || e.mensagem.trim().endsWith("?")) {
      analise = { ...base, categoria: "pergunta", entendeu: null, pediu_resposta: false };
    } else {
      const palavras = palavrasConteudo(e.mensagem);
      if (/\bnao sei\b/.test(n)) {
        analise = { ...base, categoria: "resposta", entendeu: false, tipo_erro: "incompleta", pediu_resposta: false };
      } else if (palavras.length === 0) {
        analise = { ...base, categoria: "resposta", entendeu: null, pediu_resposta: false };
      } else {
        const presentes = palavras.filter((w) => textoTrechos.includes(w)).length;
        const razao = presentes / palavras.length;
        const entendeu = razao >= 0.6 && presentes >= 2 ? true : razao <= 0.34 ? false : null;
        analise = {
          ...base,
          categoria: "resposta",
          entendeu,
          tipo_erro: entendeu === false ? "conceitual" : null,
          pediu_resposta: false,
        };
      }
    }
    return { analise, uso: uso() };
  }

  async gerar(e: EntradaGeracao) {
    const t = e.trechos[0];
    if (!t) return { candidata: null, uso: uso() };
    const chave = palavrasConteudo(e.perguntaInicial + " " + e.mensagem);
    const citacao = frasePrincipal(t, chave);
    const tema = e.topico.toLowerCase();
    const prefixo = e.analise.pediu_resposta
      ? "Não vou entregar a resposta pronta, mas vou te ajudar a chegar lá. "
      : e.analise.categoria === "resposta" && e.analise.entendeu === false
        ? "Quase: ainda tem um ponto que não confere com o material. "
        : "";
    let c: Candidata;
    if (e.analise.categoria === "resposta" && e.analise.entendeu === true) {
      c = {
        texto: `Muito bem! O que você disse está de acordo com o material [C1].`,
        citacoes: [{ ref: "C1", trecho: citacao }],
        pergunta_final: "Consegue explicar com suas palavras por que isso acontece, para confirmarmos que ficou claro?",
      };
    } else if (e.nivel === 0) {
      c = {
        texto: `${prefixo}Vamos chegar lá juntos. Sua dúvida é sobre ${tema}. Antes de qualquer pista, quero entender o seu ponto de partida.`,
        citacoes: [],
        pergunta_final: `O que você já sabe sobre ${tema}?`,
      };
    } else if (e.nivel === 1) {
      c = {
        texto: `${prefixo}Pense no papel de cada etapa do processo: o material explica o que entra, o que sai e o que move cada etapa [C1].`,
        citacoes: [{ ref: "C1", trecho: citacao }],
        pergunta_final: "Qual etapa do processo está ligada à sua dúvida?",
      };
    } else if (e.nivel === 2) {
      c = {
        texto: `${prefixo}Dê uma olhada neste trecho do material: “${citacao}” [C1]`,
        citacoes: [{ ref: "C1", trecho: citacao }],
        pergunta_final: "Segundo o trecho, o que responde à sua dúvida?",
      };
    } else if (e.nivel === 3) {
      c = {
        texto: `${prefixo}Vamos a um exemplo parecido: uma padaria recebe farinha (matéria-prima) e usa a energia do forno para transformá-la em pão (produto). O material descreve um processo com a mesma lógica de entrada, energia e produto [C1].`,
        citacoes: [{ ref: "C1", trecho: citacao }],
        pergunta_final: "No seu caso, quais seriam a matéria-prima, a fonte de energia e o produto?",
      };
    } else {
      c = {
        texto: `Vamos resolver em etapas. 1. O material afirma: “${citacao}” [C1]. 2. Identifique nesse trecho o que entra no processo e o que é produzido. 3. Relacione isso com a sua dúvida inicial para montar a resposta.`,
        citacoes: [{ ref: "C1", trecho: citacao }],
        pergunta_final: "Consegue explicar a resposta com suas palavras?",
      };
    }
    return { candidata: c, uso: uso() };
  }

  async verificarVazamento(e: Parameters<ProvedorIA["verificarVazamento"]>[0]) {
    const vaza = e.nivel < 4 && /\b(a resposta (correta |certa )?(e|é)|o gabarito (e|é)|alternativa correta)\b/i.test(e.texto);
    return { vaza, motivo: vaza ? "a fala afirma a resposta" : "", uso: uso() };
  }

  async extrairConceitos(_titulo: string, texto: string) {
    const freq = new Map<string, number>();
    for (const w of palavrasConteudo(texto)) {
      if (w.length < 5) continue;
      freq.set(w, (freq.get(w) ?? 0) + 1);
    }
    const conceitos = [...freq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([w]) => w);
    return { conceitos, uso: uso() };
  }
}
