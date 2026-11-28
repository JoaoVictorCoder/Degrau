import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";

export function Logo({ claro = false }: { claro?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-2.5 font-display text-[17px] font-semibold ${claro ? "text-white" : "text-tinta"}`}>
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 19 L10 12 L14 15 L19.5 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="20" cy="5.5" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
      </svg>
      Tutor Socrático
    </span>
  );
}

type Variante = "primario" | "contorno" | "fantasma" | "perigo" | "suave";
const VARIANTES: Record<Variante, string> = {
  primario: "bg-anil text-white hover:bg-anil-escuro disabled:bg-anil/50",
  contorno: "border border-borda bg-white text-texto hover:bg-papel-2 disabled:opacity-60",
  fantasma: "text-anil hover:bg-anil-claro disabled:opacity-60",
  perigo: "border border-alerta/30 bg-white text-alerta hover:bg-alerta-fundo",
  suave: "bg-anil-claro text-anil hover:bg-[#dfe2fb]",
};

export function Botao({
  variante = "primario",
  className = "",
  carregando,
  children,
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & { variante?: Variante; carregando?: boolean }) {
  return (
    <button
      {...p}
      disabled={p.disabled || carregando}
      aria-busy={carregando || undefined}
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 py-2 text-[15px] font-semibold transition-colors disabled:cursor-not-allowed ${VARIANTES[variante]} ${className}`}
    >
      {carregando && <span className="pontinho inline-block h-2 w-2 rounded-full bg-current" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function Campo({
  rotulo,
  dica,
  id,
  erro,
  children,
}: {
  rotulo: string;
  dica?: string;
  id: string;
  erro?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[14px] font-medium text-texto">
        {rotulo}
        {dica && <span className="block text-[13px] font-normal text-suave">{dica}</span>}
      </label>
      {children}
      {erro && (
        <p id={`${id}-erro`} className="text-[13px] text-alerta">
          {erro}
        </p>
      )}
    </div>
  );
}

export const classeInput =
  "min-h-11 w-full rounded-lg border border-borda bg-white px-3.5 py-2.5 text-[15px] text-texto placeholder:text-[#9a9a93] focus:border-anil";

export function Aviso({ tipo = "info", children }: { tipo?: "info" | "erro" | "ok" | "atencao"; children: ReactNode }) {
  const c = {
    info: "bg-anil-claro text-[#262d8f] border-anil/20",
    erro: "bg-alerta-fundo text-alerta border-alerta/20",
    ok: "bg-ok-fundo text-ok border-ok/20",
    atencao: "bg-atencao-fundo text-atencao border-atencao/20",
  }[tipo];
  return (
    <div role={tipo === "erro" ? "alert" : "status"} className={`rounded-lg border px-3.5 py-2.5 text-[14px] ${c}`}>
      {children}
    </div>
  );
}

export function Pill({ tipo, children }: { tipo: "ok" | "atencao" | "alerta" | "neutro" | "anil"; children: ReactNode }) {
  const c = {
    ok: "bg-ok-fundo text-ok",
    atencao: "bg-atencao-fundo text-atencao",
    alerta: "bg-alerta-fundo text-alerta",
    neutro: "bg-borda-2 text-suave",
    anil: "bg-anil-claro text-anil",
  }[tipo];
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[13px] font-semibold ${c}`}>{children}</span>;
}

/** Diálogo acessível: foco inicial, Esc fecha, foco volta ao gatilho. */
export function Modal({
  titulo,
  aberto,
  aoFechar,
  children,
  largo,
}: {
  titulo: string;
  aberto: boolean;
  aoFechar: () => void;
  children: ReactNode;
  largo?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!aberto) return;
    const anterior = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const tecla = (e: KeyboardEvent) => e.key === "Escape" && aoFechar();
    window.addEventListener("keydown", tecla);
    return () => {
      window.removeEventListener("keydown", tecla);
      anterior?.focus();
    };
  }, [aberto, aoFechar]);
  if (!aberto) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3" onMouseDown={aoFechar}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={titulo}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        className={`flex max-h-[94vh] w-full flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ${largo ? "max-w-5xl" : "max-w-lg"}`}
      >
        <div className="flex items-center justify-between border-b border-borda-2 px-5 py-3.5">
          <h2 className="font-display text-[18px] font-semibold">{titulo}</h2>
          <button onClick={aoFechar} className="rounded-md px-2 py-1 text-[20px] leading-none text-suave hover:bg-papel" aria-label="Fechar">
            ×
          </button>
        </div>
        <div className="overflow-auto p-5">{children}</div>
      </div>
    </div>
  );
}

export function Carregando({ texto = "Carregando…" }: { texto?: string }) {
  return (
    <div role="status" className="flex items-center gap-2 p-6 text-[15px] text-suave">
      <span className="pontinho inline-block h-2.5 w-2.5 rounded-full bg-anil" aria-hidden="true" />
      {texto}
    </div>
  );
}

export function SeloDemo() {
  return (
    <span className="rounded-md bg-atencao-fundo px-2 py-0.5 text-[12px] font-semibold uppercase tracking-wide text-atencao">
      Dados fictícios
    </span>
  );
}
