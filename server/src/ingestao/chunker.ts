// Segmentação em chunks de 500..800 tokens com até 100 de sobreposição
// (RF-15), preservando âncoras de página (RN-05): cada chunk sabe em que
// deslocamento começa cada página que ele atravessa.
import { estimarTokens } from "../lib/util.ts";
import type { Pagina } from "./pdf.ts";

export interface Chunk {
  ordinal: number;
  conteudo: string;
  tokens: number;
  paginaInicio: number;
  paginaFim: number;
  ancoras: { pagina: number; inicio: number }[];
}

interface Unidade {
  texto: string;
  pagina: number;
  tokens: number;
}

function unidades(paginas: Pagina[], maxTokens: number): Unidade[] {
  const out: Unidade[] = [];
  for (const p of paginas) {
    const frases = p.texto
      .replace(/\n+/g, " ")
      .split(/(?<=[.!?;:])\s+/)
      .map((f) => f.trim())
      .filter(Boolean);
    for (const f of frases) {
      const tk = estimarTokens(f);
      if (tk <= maxTokens) {
        out.push({ texto: f, pagina: p.pagina, tokens: tk });
        continue;
      }
      // Frase gigante (tabela, lista sem pontuação): quebra por palavras.
      const palavras = f.split(" ");
      let atual: string[] = [];
      for (const w of palavras) {
        atual.push(w);
        if (estimarTokens(atual.join(" ")) >= maxTokens / 2) {
          out.push({ texto: atual.join(" "), pagina: p.pagina, tokens: estimarTokens(atual.join(" ")) });
          atual = [];
        }
      }
      if (atual.length) out.push({ texto: atual.join(" "), pagina: p.pagina, tokens: estimarTokens(atual.join(" ")) });
    }
  }
  return out;
}

function montar(us: Unidade[], ordinal: number): Chunk {
  let conteudo = "";
  const ancoras: Chunk["ancoras"] = [];
  let paginaAnterior = -1;
  for (const u of us) {
    if (conteudo) conteudo += " ";
    if (u.pagina !== paginaAnterior) {
      ancoras.push({ pagina: u.pagina, inicio: conteudo.length });
      paginaAnterior = u.pagina;
    }
    conteudo += u.texto;
  }
  return {
    ordinal,
    conteudo,
    tokens: estimarTokens(conteudo),
    paginaInicio: Math.min(...us.map((u) => u.pagina)),
    paginaFim: Math.max(...us.map((u) => u.pagina)),
    ancoras,
  };
}

export function segmentar(
  paginas: Pagina[],
  opts: { alvoMin: number; alvoMax: number; sobreposicao: number },
): Chunk[] {
  const us = unidades(paginas, opts.alvoMax);
  const chunks: Chunk[] = [];
  let atual: Unidade[] = [];
  let tokens = 0;
  let inicioNovo = 0; // quantas unidades do início de `atual` são sobreposição

  for (const u of us) {
    if (tokens + u.tokens > opts.alvoMax && tokens >= opts.alvoMin && atual.length > inicioNovo) {
      chunks.push(montar(atual, chunks.length));
      // Sobreposição: últimas unidades que somam até `sobreposicao` tokens.
      const sob: Unidade[] = [];
      let st = 0;
      for (let i = atual.length - 1; i >= 0; i--) {
        if (st + atual[i]!.tokens > opts.sobreposicao) break;
        sob.unshift(atual[i]!);
        st += atual[i]!.tokens;
      }
      atual = sob;
      tokens = st;
      inicioNovo = sob.length;
    }
    atual.push(u);
    tokens += u.tokens;
  }
  if (atual.length > inicioNovo) chunks.push(montar(atual, chunks.length));
  return chunks;
}
