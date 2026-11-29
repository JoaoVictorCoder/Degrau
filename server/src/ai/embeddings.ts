// Provedores de embeddings. Um modelo/dimensão é fixado por versão de índice
// (DEC-06): chunks guardam embedding_modelo e a busca só compara vetores do
// mesmo modelo.
import { normalizarTexto } from "../lib/util.ts";
import type { ProvedorEmbeddings } from "./tipos.ts";

const STOP = new Set(
  "a o as os um uma de do da dos das em no na nos nas por pelo pela para com sem que se e ou mas como mais ja nao eu voce ele ela isso esse essa este esta ao aos sua seu suas seus".split(
    " ",
  ),
);

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Radical simples para português (remove sufixos de plural/gênero). */
function radical(w: string): string {
  if (w.length <= 4) return w;
  return w.replace(/(oes|aes|ais|eis|ois|ns|es|s|a|o)$/, "");
}

/**
 * Embedding lexical determinístico (hashing trick com unigramas radicais,
 * bigramas e trigramas de caracteres). Não é semântico; serve para testes,
 * ambiente offline e como baseline de recuperação.
 */
export class EmbeddingsHash implements ProvedorEmbeddings {
  readonly modelo = "hash-lexical-v1";
  readonly dimensao = 512;

  async embed(textos: string[]): Promise<number[][]> {
    return textos.map((t) => this.um(t));
  }

  private um(texto: string): number[] {
    const v = new Array<number>(this.dimensao).fill(0);
    const palavras = normalizarTexto(texto)
      .split(" ")
      .filter((w) => w.length > 1 && !STOP.has(w))
      .map(radical);
    const add = (feat: string, peso: number) => {
      const h = fnv1a(feat);
      v[h % this.dimensao]! += (h & 0x80000000 ? -1 : 1) * peso;
    };
    for (let i = 0; i < palavras.length; i++) {
      const w = palavras[i]!;
      add("w:" + w, 1);
      if (i + 1 < palavras.length) add("b:" + w + "_" + palavras[i + 1], 0.7);
      const p = `#${w}#`;
      for (let j = 0; j + 3 <= p.length; j++) add("c:" + p.slice(j, j + 3), 0.25);
    }
    const norma = Math.hypot(...v) || 1;
    return v.map((x) => x / norma);
  }
}

/** multilingual-e5-small (384 dim) rodando localmente via transformers.js. */
export class EmbeddingsLocal implements ProvedorEmbeddings {
  readonly modelo = "Xenova/multilingual-e5-small";
  readonly dimensao = 384;
  private extrator: Promise<(t: string[], o: object) => Promise<{ tolist(): number[][] }>> | null = null;

  private carregar() {
    if (!this.extrator) {
      this.extrator = (async () => {
        // Import dinâmico: dependência opcional (npm i @huggingface/transformers).
        const nomePacote = "@huggingface/transformers";
        const mod = (await import(nomePacote)) as {
          pipeline: (tarefa: string, modelo: string, o?: object) => Promise<never>;
        };
        return mod.pipeline("feature-extraction", this.modelo, { dtype: "q8" });
      })();
    }
    return this.extrator;
  }

  async embed(textos: string[], tipo: "query" | "passage"): Promise<number[][]> {
    const ext = await this.carregar();
    const saida: number[][] = [];
    for (let i = 0; i < textos.length; i += 16) {
      const lote = textos.slice(i, i + 16).map((t) => `${tipo}: ${t}`);
      const r = await ext(lote, { pooling: "mean", normalize: true });
      saida.push(...r.tolist());
    }
    return saida;
  }
}

/** Limiar inicial por modelo (RF-19). Deve ser recalibrado por corpus. */
export function limiarPadrao(modelo: string): number {
  if (modelo.startsWith("Xenova/multilingual-e5")) return 0.8;
  return 0.12;
}
