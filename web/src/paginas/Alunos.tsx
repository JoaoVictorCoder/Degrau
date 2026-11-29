import { useCallback, useEffect, useState } from "react";
import { api, ErroApi, type AlunoDaTurma, type Turma } from "../api.ts";
import { Aviso, Botao, Carregando, SeloDemo } from "../ui.tsx";

function quando(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

/** Alunos matriculados na turma, com o uso do tutor e a opção de remover. */
export function Alunos({ turma, aoMudar }: { turma: Turma; aoMudar: () => Promise<unknown> }) {
  const [alunos, setAlunos] = useState<AlunoDaTurma[] | null>(null);
  const [aviso, setAviso] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const [busca, setBusca] = useState("");

  const carregar = useCallback(async () => {
    const r = await api<{ alunos: AlunoDaTurma[] }>(`/turmas/${turma.id}/alunos`);
    setAlunos(r.alunos);
  }, [turma.id]);
  useEffect(() => {
    setAlunos(null);
    carregar().catch((x) => setAviso({ tipo: "erro", texto: x instanceof ErroApi ? x.message : "Não foi possível carregar os alunos." }));
  }, [carregar]);

  async function remover(a: AlunoDaTurma) {
    if (!window.confirm(`Remover ${a.nome} da turma? O histórico fica guardado e o aluno pode voltar com o código de convite.`)) return;
    try {
      await api(`/turmas/${turma.id}/alunos/${a.id}`, { method: "DELETE" });
      setAviso({ tipo: "ok", texto: `${a.nome} foi removido da turma.` });
      await carregar();
      await aoMudar();
    } catch (x) {
      setAviso({ tipo: "erro", texto: x instanceof ErroApi ? x.message : "Não foi possível remover." });
    }
  }

  const filtro = busca.trim().toLowerCase();
  const lista = (alunos ?? []).filter((a) => !filtro || a.nome.toLowerCase().includes(filtro) || a.email.includes(filtro));

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[15px] text-suave">{turma.nome}</p>
          <h1 className="font-display text-[32px] leading-tight font-bold">Alunos da turma</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-[15px] text-suave">
            {alunos ? `${alunos.length} matriculados` : "…"}
            {turma.convite?.codigo && (
              <>
                · novos alunos entram com o código{" "}
                <code className="rounded-md bg-anil-claro px-2 py-0.5 font-mono font-semibold tracking-wider text-anil">{turma.convite.codigo}</code>
              </>
            )}
            {turma.demo && <SeloDemo />}
          </p>
        </div>
        <label className="w-full sm:w-72">
          <span className="sr-only">Buscar aluno</span>
          <input
            className="min-h-10 w-full rounded-lg border border-borda bg-white px-3 text-[15px]"
            placeholder="Buscar por nome ou e-mail"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
          />
        </label>
      </div>

      {aviso && (
        <div className="mt-5">
          <Aviso tipo={aviso.tipo}>{aviso.texto}</Aviso>
        </div>
      )}

      {!alunos ? (
        <Carregando />
      ) : (
        <div className="mt-6 overflow-x-auto rounded-xl border border-borda bg-white">
          <table className="w-full min-w-[680px] text-left text-[15px]">
            <thead className="border-b border-borda-2 text-[14px] text-suave">
              <tr>
                <th className="px-4 py-3 font-medium">Aluno</th>
                <th className="px-4 py-3 font-medium">Entrou em</th>
                <th className="px-4 py-3 text-right font-medium">Dúvidas</th>
                <th className="px-4 py-3 text-right font-medium">Resolvidas</th>
                <th className="px-4 py-3 text-right font-medium">Atividades</th>
                <th className="px-4 py-3 font-medium">Último uso</th>
                <th className="px-4 py-3">
                  <span className="sr-only">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {lista.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-suave">
                    {alunos.length === 0 ? "Nenhum aluno ainda. Compartilhe o código de convite com a turma." : "Nenhum aluno encontrado."}
                  </td>
                </tr>
              )}
              {lista.map((a) => (
                <tr key={a.id} className="border-b border-borda-2 last:border-0">
                  <td className="px-4 py-3">
                    <span className="font-semibold">{a.nome}</span>
                    <span className="block text-[13px] text-suave">{a.email}</span>
                  </td>
                  <td className="px-4 py-3">{quando(a.entrou_em)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{a.sessoes}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{a.resolvidas}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{a.atividades}</td>
                  <td className="px-4 py-3">{quando(a.ultima_atividade)}</td>
                  <td className="px-4 py-3 text-right">
                    <Botao variante="perigo" className="min-h-8 px-2.5 text-[13px]" onClick={() => remover(a)}>
                      Remover
                    </Botao>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-[13px] text-suave">
        Os números mostram uso do tutor, não desempenho. Eles servem para orientar o apoio, nunca como nota.
      </p>
    </div>
  );
}
