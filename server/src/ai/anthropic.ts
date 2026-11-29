// Provedor Claude via SDK oficial. Usa saída estruturada (JSON validado por
// schema) e fallback do servidor em caso de recusa. O modelo não recebe
// ferramentas: não acessa banco, arquivos nem execução (RI-06).
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod/v4";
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

type Esforco = "low" | "medium" | "high";

export class ErroProvedor extends Error {
  readonly transitorio: boolean;
  constructor(msg: string, transitorio: boolean) {
    super(msg);
    this.transitorio = transitorio;
  }
}

export class ProvedorAnthropic implements ProvedorIA {
  readonly nome = "anthropic";
  readonly modelo: string;
  private readonly modeloAvaliador: string;
  private readonly client: Anthropic;
  private readonly fallbackServidor: boolean;

  constructor(opts: { modelo: string; modeloAvaliador: string; timeoutMs?: number; fallbackServidor?: boolean }) {
    this.modelo = opts.modelo;
    this.modeloAvaliador = opts.modeloAvaliador;
    this.fallbackServidor = opts.fallbackServidor ?? true;
    // Até 2 retries do SDK para 408/409/429/5xx com backoff (RNF-20).
    this.client = new Anthropic({ timeout: opts.timeoutMs ?? 40_000, maxRetries: 2 });
  }

  private async estruturado<S extends z.ZodType>(args: {
    modelo: string;
    sistema: string;
    usuario: string;
    schema: S;
    esforco: Esforco;
    maxTokens: number;
  }): Promise<{ valor: z.infer<S> | null; uso: Uso }> {
    try {
      const base = {
        model: args.modelo,
        max_tokens: args.maxTokens,
        system: [{ type: "text" as const, text: args.sistema, cache_control: { type: "ephemeral" as const } }],
        messages: [{ role: "user" as const, content: args.usuario }],
      };
      // Fallback do servidor em recusa só existe na API oficial; gateways
      // compatíveis (ANTHROPIC_BASE_URL) recebem a chamada padrão.
      const resp = this.fallbackServidor
        ? await this.client.beta.messages.parse({
            ...base,
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            output_config: { effort: args.esforco, format: betaZodOutputFormat(args.schema) },
          })
        : await this.client.messages.parse({
            ...base,
            output_config: { effort: args.esforco, format: zodOutputFormat(args.schema) },
          });
      const uso: Uso = {
        modelo: resp.model,
        entrada: resp.usage.input_tokens + (resp.usage.cache_read_input_tokens ?? 0),
        saida: resp.usage.output_tokens,
      };
      if (resp.stop_reason === "refusal" || resp.stop_reason === "max_tokens") {
        return { valor: null, uso };
      }
      const parsed = resp.parsed_output;
      if (parsed == null) return { valor: null, uso };
      const ok = args.schema.safeParse(parsed);
      return { valor: ok.success ? (ok.data as z.infer<S>) : null, uso };
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.InternalServerError) {
        throw new ErroProvedor("Provedor de IA indisponível no momento.", true);
      }
      if (e instanceof Anthropic.APIConnectionError) {
        throw new ErroProvedor("Falha de conexão com o provedor de IA.", true);
      }
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
        throw new ErroProvedor("Credencial do provedor de IA inválida.", false);
      }
      if (e instanceof Anthropic.APIError) {
        throw new ErroProvedor(`Erro do provedor de IA (${e.status ?? "?"}).`, (e.status ?? 0) >= 500);
      }
      // Erro de parse do JSON estruturado: tratado como saída inválida.
      if (e instanceof SyntaxError) return { valor: null, uso: { modelo: args.modelo, entrada: 0, saida: 0 } };
      throw e;
    }
  }

  async avaliar(e: Parameters<ProvedorIA["avaliar"]>[0]) {
    const r = await this.estruturado({
      modelo: this.modeloAvaliador,
      sistema: SISTEMA_AVALIADOR,
      usuario: usuarioAvaliador(e),
      schema: AnaliseSchema,
      esforco: "low",
      maxTokens: 8000,
    });
    return { analise: r.valor, uso: r.uso };
  }

  async gerar(e: Parameters<ProvedorIA["gerar"]>[0]) {
    const r = await this.estruturado({
      modelo: this.modelo,
      sistema: sistemaGerador(e.nivel, e.modo),
      usuario: usuarioGerador(e),
      schema: CandidataSchema,
      esforco: "medium",
      maxTokens: 16000,
    });
    return { candidata: r.valor, uso: r.uso };
  }

  async verificarVazamento(e: Parameters<ProvedorIA["verificarVazamento"]>[0]) {
    const r = await this.estruturado({
      modelo: this.modeloAvaliador,
      sistema: SISTEMA_VAZAMENTO,
      usuario: usuarioVazamento(e),
      schema: VazamentoSchema,
      esforco: "low",
      maxTokens: 8000,
    });
    // Saída inválida do auditor é tratada como reprovação (falha segura).
    if (!r.valor) return { vaza: true, motivo: "auditoria inconclusiva", uso: r.uso };
    return { vaza: r.valor.revela_resposta, motivo: r.valor.motivo, uso: r.uso };
  }

  async extrairConceitos(titulo: string, texto: string) {
    const r = await this.estruturado({
      modelo: this.modeloAvaliador,
      sistema: SISTEMA_CONCEITOS,
      usuario: `<titulo>${titulo}</titulo>\n<material>\n${texto.slice(0, 60_000)}\n</material>`,
      schema: ConceitosSchema,
      esforco: "low",
      maxTokens: 8000,
    });
    return { conceitos: r.valor?.conceitos ?? [], uso: r.uso };
  }
}
