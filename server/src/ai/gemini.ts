// Provedor Google Gemini via API REST oficial (generateContent). Mesmos prompts
// e mesmos schemas do provedor Claude: a saída é pedida em JSON guiado por
// schema e SEMPRE revalidada com zod antes de qualquer uso. O modelo não
// recebe ferramentas (RI-06). Plano gratuito: o Google pode usar os dados para
// melhorar produtos, então serve à demo com dados fictícios, não a dados reais.
import { z } from "zod/v4";
import { ErroProvedor } from "./anthropic.ts";
import {
  AnaliseSchema,
  CandidataSchema,
  ConceitosSchema,
  VazamentoSchema,
  type ProvedorIA,
  type Uso,
} from "./tipos.ts";
import {
  SISTEMA_AVALIADOR,
  SISTEMA_CONCEITOS,
  SISTEMA_VAZAMENTO,
  sistemaGerador,
  usuarioAvaliador,
  usuarioGerador,
  usuarioVazamento,
} from "./prompts.ts";

const BASE = "https://generativelanguage.googleapis.com/v1beta";

interface RespostaGemini {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  error?: { code?: number; message?: string; status?: string; details?: { "@type"?: string; retryDelay?: string }[] };
}

/** 429 de cota (ex.: limite diário do plano gratuito): repetir em segundos não adianta. */
export class CotaEsgotada extends ErroProvedor {}

function atrasoSugeridoS(j: RespostaGemini): number {
  const d = j.error?.details?.find((x) => x["@type"]?.includes("RetryInfo"))?.retryDelay;
  const s = d ? Number.parseFloat(d) : NaN;
  return Number.isFinite(s) ? s : 0;
}

/** JSON Schema a partir do zod, sem metadados que a API não usa. */
export function schemaJson(schema: z.ZodType): Record<string, unknown> {
  const s = z.toJSONSchema(schema) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

export class ProvedorGemini implements ProvedorIA {
  readonly nome = "gemini";
  readonly modelo: string;
  private readonly modeloAvaliador: string;
  private readonly chave: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  /** Se a API recusar o schema uma vez, passa a pedir só JSON (validado pelo zod). */
  private semSchema = false;

  constructor(opts: { chave: string; modelo: string; modeloAvaliador: string; timeoutMs?: number; fetchFn?: typeof fetch }) {
    this.chave = opts.chave;
    this.modelo = opts.modelo;
    this.modeloAvaliador = opts.modeloAvaliador;
    this.timeoutMs = opts.timeoutMs ?? 40_000;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private async chamar(modelo: string, corpo: object): Promise<RespostaGemini & { _status: number }> {
    let ultimo: unknown;
    for (let tentativa = 0; tentativa < 3; tentativa++) {
      if (tentativa > 0) await new Promise((r) => setTimeout(r, 800 * 2 ** (tentativa - 1) + Math.random() * 400));
      try {
        const r = await this.fetchFn(`${BASE}/models/${encodeURIComponent(modelo)}:generateContent`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": this.chave },
          body: JSON.stringify(corpo),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const j = (await r.json().catch(() => ({}))) as RespostaGemini;
        if (r.status === 429 && atrasoSugeridoS(j) > 10) {
          throw new CotaEsgotada(`Cota do Gemini esgotada para ${modelo}.`, true);
        }
        // 429 e 5xx são transitórios: novo backoff (RNF-20).
        if (r.status === 429 || r.status >= 500) {
          ultimo = new ErroProvedor(`Gemini indisponível (${r.status}).`, true);
          continue;
        }
        return { ...j, _status: r.status };
      } catch (e) {
        if (e instanceof CotaEsgotada) throw e;
        ultimo = new ErroProvedor("Falha de conexão com o Gemini.", true);
      }
    }
    throw ultimo;
  }

  private async estruturado<S extends z.ZodType>(args: {
    modelo: string;
    sistema: string;
    usuario: string;
    schema: S;
    maxTokens: number;
  }): Promise<{ valor: z.infer<S> | null; uso: Uso }> {
    const corpo = (comSchema: boolean) => ({
      systemInstruction: { parts: [{ text: args.sistema }] },
      contents: [{ role: "user", parts: [{ text: args.usuario }] }],
      generationConfig: {
        responseMimeType: "application/json",
        ...(comSchema ? { responseJsonSchema: schemaJson(args.schema) } : {}),
        maxOutputTokens: args.maxTokens,
        temperature: 0.4,
      },
    });
    let modelo = args.modelo;
    const chamarComReserva = async (comSchema: boolean) => {
      try {
        return await this.chamar(modelo, corpo(comSchema));
      } catch (e) {
        // Cota do modelo principal esgotada: segue com o modelo do avaliador.
        if (!(e instanceof CotaEsgotada) || modelo === this.modeloAvaliador) throw e;
        console.warn(JSON.stringify({ nivel: "warn", msg: "cota do Gemini esgotada; usando modelo reserva", modelo, reserva: this.modeloAvaliador }));
        modelo = this.modeloAvaliador;
        return this.chamar(modelo, corpo(comSchema));
      }
    };
    let r = await chamarComReserva(!this.semSchema);
    if (r._status === 400 && !this.semSchema && /schema/i.test(r.error?.message ?? "")) {
      this.semSchema = true;
      r = await chamarComReserva(false);
    }
    if (r._status === 401 || r._status === 403) throw new ErroProvedor("Chave do Gemini inválida ou sem permissão.", false);
    if (r._status === 404) throw new ErroProvedor(`Modelo Gemini "${modelo}" não encontrado.`, false);
    if (r._status >= 400) throw new ErroProvedor(`Erro do Gemini (${r._status}).`, false);

    const u = r.usageMetadata ?? {};
    const uso: Uso = {
      modelo,
      entrada: u.promptTokenCount ?? 0,
      saida: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
    };
    const cand = r.candidates?.[0];
    // Bloqueio de segurança, corte por tamanho ou ausência de resposta: inválido.
    if (r.promptFeedback?.blockReason || !cand || (cand.finishReason && cand.finishReason !== "STOP")) {
      return { valor: null, uso };
    }
    const texto = (cand.content?.parts ?? [])
      .filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("")
      .trim()
      .replace(/^```(?:json)?\s*|\s*```$/g, "");
    try {
      const ok = args.schema.safeParse(JSON.parse(texto));
      return { valor: ok.success ? (ok.data as z.infer<S>) : null, uso };
    } catch {
      return { valor: null, uso };
    }
  }

  async avaliar(e: Parameters<ProvedorIA["avaliar"]>[0]) {
    const r = await this.estruturado({
      modelo: this.modeloAvaliador,
      sistema: SISTEMA_AVALIADOR,
      usuario: usuarioAvaliador(e),
      schema: AnaliseSchema,
      maxTokens: 8192,
    });
    return { analise: r.valor, uso: r.uso };
  }

  async gerar(e: Parameters<ProvedorIA["gerar"]>[0]) {
    const r = await this.estruturado({
      modelo: this.modelo,
      sistema: sistemaGerador(e.nivel, e.modo),
      usuario: usuarioGerador(e),
      schema: CandidataSchema,
      maxTokens: 8192,
    });
    return { candidata: r.valor, uso: r.uso };
  }

  async verificarVazamento(e: Parameters<ProvedorIA["verificarVazamento"]>[0]) {
    const r = await this.estruturado({
      modelo: this.modeloAvaliador,
      sistema: SISTEMA_VAZAMENTO,
      usuario: usuarioVazamento(e),
      schema: VazamentoSchema,
      maxTokens: 4096,
    });
    // Auditoria inválida conta como reprovação (falha segura).
    if (!r.valor) return { vaza: true, motivo: "auditoria inconclusiva", uso: r.uso };
    return { vaza: r.valor.revela_resposta, motivo: r.valor.motivo, uso: r.uso };
  }

  async extrairConceitos(titulo: string, texto: string) {
    const r = await this.estruturado({
      modelo: this.modeloAvaliador,
      sistema: SISTEMA_CONCEITOS,
      usuario: `<titulo>${titulo}</titulo>\n<material>\n${texto.slice(0, 60_000)}\n</material>`,
      schema: ConceitosSchema,
      maxTokens: 4096,
    });
    return { conceitos: r.valor?.conceitos ?? [], uso: r.uso };
  }
}
