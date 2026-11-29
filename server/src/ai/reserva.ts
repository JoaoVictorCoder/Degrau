// Provedor com reserva: se o provedor principal falhar (cota gratuita esgotada,
// indisponibilidade), a chamada vai para o provedor reserva em vez de derrubar o
// turno, e o principal fica em pausa por um tempo para não somar esperas. Usado
// na demonstração pública, que precisa continuar respondendo durante a
// avaliação. O uso registrado traz o modelo que de fato respondeu.
import { ErroProvedor } from "./anthropic.ts";
import { CotaEsgotada } from "./gemini.ts";
import type { ProvedorIA } from "./tipos.ts";

type Log = (msg: string, extra: Record<string, unknown>) => void;

export class ProvedorComReserva implements ProvedorIA {
  readonly nome: string;
  readonly modelo: string;
  private pausaAte = 0;
  private readonly principal: ProvedorIA;
  private readonly reserva: ProvedorIA;
  private readonly log: Log;
  private readonly agora: () => number;

  constructor(opts: { principal: ProvedorIA; reserva: ProvedorIA; log?: Log; agora?: () => number }) {
    this.principal = opts.principal;
    this.reserva = opts.reserva;
    this.nome = opts.principal.nome;
    this.modelo = opts.principal.modelo;
    this.log = opts.log ?? ((msg, extra) => console.warn(JSON.stringify({ nivel: "warn", msg, ...extra })));
    this.agora = opts.agora ?? Date.now;
  }

  get emPausa(): boolean {
    return this.agora() < this.pausaAte;
  }

  private async com<T>(op: string, f: (p: ProvedorIA) => Promise<T>): Promise<T> {
    if (this.emPausa) return f(this.reserva);
    try {
      return await f(this.principal);
    } catch (e) {
      if (!(e instanceof ErroProvedor)) throw e;
      // Cota diária: pausa longa. Indisponibilidade: pausa curta.
      const pausaMs = e instanceof CotaEsgotada ? 30 * 60_000 : 2 * 60_000;
      this.pausaAte = this.agora() + pausaMs;
      this.log("provedor principal falhou; usando reserva", { op, erro: e.message, pausa_min: pausaMs / 60_000 });
      return f(this.reserva);
    }
  }

  avaliar(e: Parameters<ProvedorIA["avaliar"]>[0]) {
    return this.com("avaliar", (p) => p.avaliar(e));
  }
  gerar(e: Parameters<ProvedorIA["gerar"]>[0]) {
    return this.com("gerar", (p) => p.gerar(e));
  }
  verificarVazamento(e: Parameters<ProvedorIA["verificarVazamento"]>[0]) {
    return this.com("verificarVazamento", (p) => p.verificarVazamento(e));
  }
  extrairConceitos(titulo: string, texto: string) {
    return this.com("extrairConceitos", (p) => p.extrairConceitos(titulo, texto));
  }
}
