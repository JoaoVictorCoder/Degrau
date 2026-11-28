import { Fragment, type ReactNode } from "react";
import type { Citacao } from "../api.ts";

/** Texto do tutor com marcadores [C1] trocados por chips de página (sem HTML: React escapa tudo). */
function comMarcadores(texto: string, citacoes: Citacao[], abrir: (c: Citacao) => void): ReactNode[] {
  const partes = texto.split(/(\[C\d+\])/g);
  return partes.map((p, i) => {
    const m = p.match(/^\[(C\d+)\]$/);
    if (!m) return <Fragment key={i}>{negrito(p)}</Fragment>;
    const c = citacoes.find((x) => x.ref === m[1]);
    if (!c) return null;
    return (
      <button
        key={i}
        type="button"
        onClick={() => abrir(c)}
        className="mx-0.5 inline-flex translate-y-[-1px] items-center rounded bg-citacao px-1.5 text-[12px] font-semibold text-citacao-fonte hover:underline"
        aria-label={`Abrir ${c.titulo}, página ${c.pagina}`}
      >
        p. {c.pagina}
      </button>
    );
  });
}

function negrito(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*)/g).map((x, i) => (x.startsWith("**") ? <strong key={i}>{x.slice(2, -2)}</strong> : x));
}

/** Separa o texto em parágrafos; trechos “entre aspas” do material viram blocos de citação, como no protótipo. */
export function MensagemTutor({
  conteudo,
  pergunta,
  citacoes,
  tipo,
  abrir,
}: {
  conteudo: string;
  pergunta: string | null;
  citacoes: Citacao[];
  tipo?: string;
  abrir: (c: Citacao) => void;
}) {
  const aspas = conteudo.match(/“([^”]{12,})”\s*(\[C\d+\])?/);
  const citAspas = aspas?.[2] ? citacoes.find((c) => `[${c.ref}]` === aspas[2]) : undefined;
  const antes = aspas ? conteudo.slice(0, aspas.index).replace(/[:\s]+$/, ":") : conteudo;
  const depois = aspas ? conteudo.slice(aspas.index! + aspas[0].length) : "";
  const usadas = new Set<string>();
  for (const m of conteudo.matchAll(/\[(C\d+)\]/g)) usadas.add(m[1]!);
  const extras = citacoes.filter((c) => usadas.has(c.ref) && c.ref !== citAspas?.ref);

  return (
    <div className="flex flex-col gap-3 text-[16px] leading-relaxed">
      {tipo === "abstencao" && (
        <span className="text-[12px] font-semibold uppercase tracking-wide text-atencao">Limite do material</span>
      )}
      <p className="whitespace-pre-line">{comMarcadores(antes, citacoes, abrir)}</p>
      {aspas && (
        <figure className="rounded-lg bg-citacao px-4 py-3">
          <blockquote className="text-[15px] text-[#3a3a36]">“{aspas[1]}”</blockquote>
          {citAspas && (
            <figcaption className="mt-1.5">
              <button
                type="button"
                onClick={() => abrir(citAspas)}
                className="text-[14px] font-semibold text-citacao-fonte hover:underline"
              >
                {citAspas.titulo} · p. {citAspas.pagina}
                {citAspas.retirado ? " (retirado)" : ""}
              </button>
            </figcaption>
          )}
        </figure>
      )}
      {depois.trim() && <p className="whitespace-pre-line">{comMarcadores(depois.trim(), citacoes, abrir)}</p>}
      {extras.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Trechos citados">
          {extras.map((c) => (
            <li key={c.ref} className="rounded-lg bg-citacao px-4 py-2.5">
              <p className="text-[14px] text-[#3a3a36]">“{c.trecho}”</p>
              <button type="button" onClick={() => abrir(c)} className="mt-1 text-[13px] font-semibold text-citacao-fonte hover:underline">
                {c.titulo} · p. {c.pagina}
                {c.retirado ? " (retirado)" : ""}
              </button>
            </li>
          ))}
        </ul>
      )}
      {pergunta && <p className="font-semibold">{pergunta}</p>}
    </div>
  );
}
