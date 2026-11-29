import { useState, type FormEvent } from "react";
import { api, ErroApi, type TurmaDoProfessor } from "../api.ts";
import { Aviso, Botao, Campo, classeInput, Modal, Pill, SeloDemo } from "../ui.tsx";

/** Gestão de turmas do professor: visão geral, renomear, arquivar e convite. */
export function Turmas({
  turmas,
  turmaAtual,
  abrir,
  recarregar,
  novaTurma,
}: {
  turmas: TurmaDoProfessor[];
  turmaAtual: string | null;
  abrir: (id: string, pagina?: string) => void;
  recarregar: () => Promise<unknown>;
  novaTurma: () => void;
}) {
  const [renomeando, setRenomeando] = useState<TurmaDoProfessor | null>(null);
  const [aviso, setAviso] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const ativas = turmas.filter((t) => t.status === "ativa");
  const arquivadas = turmas.filter((t) => t.status === "arquivada");

  async function mudarStatus(t: TurmaDoProfessor) {
    const arquivar = t.status === "ativa";
    if (
      arquivar &&
      !window.confirm(`Arquivar “${t.nome}”? Os alunos continuam vendo o histórico, mas não abrem novas dúvidas. Você pode reativar depois.`)
    )
      return;
    try {
      await api(`/turmas/${t.id}`, { method: "PATCH", body: { status: arquivar ? "arquivada" : "ativa" } });
      setAviso({ tipo: "ok", texto: arquivar ? `“${t.nome}” foi arquivada.` : `“${t.nome}” foi reativada.` });
      await recarregar();
    } catch (x) {
      setAviso({ tipo: "erro", texto: x instanceof ErroApi ? x.message : "Não foi possível atualizar a turma." });
    }
  }

  async function convite(t: TurmaDoProfessor, acao: "regenerar" | "desativar") {
    const msg = acao === "regenerar" ? "Gerar um novo código? O código atual deixa de funcionar." : "Desativar o convite? Ninguém novo conseguirá entrar.";
    if (!window.confirm(msg)) return;
    try {
      await api(`/turmas/${t.id}/convite`, { body: { acao } });
      await recarregar();
    } catch (x) {
      setAviso({ tipo: "erro", texto: x instanceof ErroApi ? x.message : "Não foi possível alterar o convite." });
    }
  }

  const cartao = (t: TurmaDoProfessor) => (
    <li key={t.id} className={`flex flex-col rounded-2xl border bg-white p-5 ${t.id === turmaAtual ? "border-anil" : "border-borda"}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold uppercase tracking-wider text-suave">{t.disciplina}</p>
          <h2 className="mt-0.5 font-display text-[20px] leading-tight font-bold">{t.nome}</h2>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {t.status === "arquivada" ? <Pill tipo="neutro">Arquivada</Pill> : t.id === turmaAtual ? <Pill tipo="anil">Selecionada</Pill> : null}
          {t.demo && <SeloDemo />}
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-4 gap-2 text-center">
        {(
          [
            ["Alunos", t.alunos],
            ["Tópicos", t.topicos],
            ["Materiais", t.materiais],
            ["Atividades", t.atividades],
          ] as const
        ).map(([r, v]) => (
          <div key={r} className="rounded-lg bg-papel px-1 py-2">
            <dt className="text-[12px] text-suave">{r}</dt>
            <dd className="font-display text-[20px] font-bold">{v}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-4 flex flex-wrap items-center gap-2 text-[14px]">
        <span className="text-suave">Convite:</span>
        {t.convite_codigo ? (
          <>
            <code className="rounded-md bg-anil-claro px-2 py-0.5 font-mono font-semibold tracking-wider text-anil">{t.convite_codigo}</code>
            <button
              className="text-anil underline-offset-2 hover:underline"
              onClick={() => navigator.clipboard?.writeText(t.convite_codigo!).then(() => setAviso({ tipo: "ok", texto: `Código ${t.convite_codigo} copiado.` }))}
            >
              Copiar
            </button>
            <button className="text-suave underline-offset-2 hover:underline" onClick={() => convite(t, "regenerar")}>
              Novo código
            </button>
            <button className="text-suave underline-offset-2 hover:underline" onClick={() => convite(t, "desativar")}>
              Desativar
            </button>
          </>
        ) : (
          <>
            <span className="text-suave">desativado</span>
            <button className="text-anil underline-offset-2 hover:underline" onClick={() => convite(t, "regenerar")}>
              Gerar código
            </button>
          </>
        )}
      </div>

      <div className="mt-5 flex flex-wrap gap-2 border-t border-borda-2 pt-4">
        <Botao className="min-h-9 px-3 text-[14px]" onClick={() => abrir(t.id)}>
          Abrir turma
        </Botao>
        <Botao variante="contorno" className="min-h-9 px-3 text-[14px]" onClick={() => abrir(t.id, "alunos")}>
          Alunos
        </Botao>
        <Botao variante="contorno" className="min-h-9 px-3 text-[14px]" onClick={() => abrir(t.id, "atividades")}>
          Atividades
        </Botao>
        <Botao variante="fantasma" className="min-h-9 px-3 text-[14px]" onClick={() => setRenomeando(t)}>
          Renomear
        </Botao>
        <Botao variante="fantasma" className="min-h-9 px-3 text-[14px]" onClick={() => mudarStatus(t)}>
          {t.status === "ativa" ? "Arquivar" : "Reativar"}
        </Botao>
      </div>
    </li>
  );

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[15px] text-suave">Gestão de turmas</p>
          <h1 className="font-display text-[32px] leading-tight font-bold">Minhas turmas</h1>
          <p className="mt-1 text-[15px] text-suave">
            {ativas.length} {ativas.length === 1 ? "turma ativa" : "turmas ativas"}
            {arquivadas.length > 0 && ` · ${arquivadas.length} arquivada${arquivadas.length > 1 ? "s" : ""}`}. Um aluno pode estar em várias turmas: ele entra em cada uma com o código.
          </p>
        </div>
        <Botao onClick={novaTurma}>+ Nova turma</Botao>
      </div>

      {aviso && (
        <div className="mt-5">
          <Aviso tipo={aviso.tipo}>{aviso.texto}</Aviso>
        </div>
      )}

      <ul className="mt-6 grid gap-5 md:grid-cols-2">{ativas.map(cartao)}</ul>
      {arquivadas.length > 0 && (
        <section className="mt-10" aria-labelledby="arq-titulo">
          <h2 id="arq-titulo" className="text-[18px] font-semibold text-suave">
            Arquivadas
          </h2>
          <ul className="mt-3 grid gap-5 opacity-80 md:grid-cols-2">{arquivadas.map(cartao)}</ul>
        </section>
      )}

      <Renomear
        turma={renomeando}
        aoFechar={() => setRenomeando(null)}
        aoSalvar={async () => {
          setRenomeando(null);
          await recarregar();
        }}
      />
    </div>
  );
}

function Renomear({ turma, aoFechar, aoSalvar }: { turma: TurmaDoProfessor | null; aoFechar: () => void; aoSalvar: () => void }) {
  const [nome, setNome] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [de, setDe] = useState<string | null>(null);
  if (turma && de !== turma.id) {
    setDe(turma.id);
    setNome(turma.nome);
    setErro(null);
  }
  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (!turma) return;
    setEnviando(true);
    try {
      await api(`/turmas/${turma.id}`, { method: "PATCH", body: { nome } });
      setDe(null);
      aoSalvar();
    } catch (x) {
      setErro(x instanceof ErroApi ? x.message : "Não foi possível renomear.");
    } finally {
      setEnviando(false);
    }
  }
  return (
    <Modal
      titulo="Renomear turma"
      aberto={!!turma}
      aoFechar={() => {
        setDe(null);
        aoFechar();
      }}
    >
      <form onSubmit={salvar} className="flex flex-col gap-4">
        <Campo rotulo="Nome da turma" id="rn-nome" erro={erro}>
          <input id="rn-nome" className={classeInput} value={nome} onChange={(e) => setNome(e.target.value)} maxLength={120} required />
        </Campo>
        <Botao type="submit" carregando={enviando}>
          Salvar
        </Botao>
      </form>
    </Modal>
  );
}
