import { useCallback, useEffect, useState, type FormEvent } from "react";
import { NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { api, ErroApi, type Turma, type TurmaDoProfessor } from "../api.ts";
import { useAuth } from "../App.tsx";
import { Aviso, Botao, Campo, Carregando, classeInput, Logo, Modal } from "../ui.tsx";
import { Materiais } from "./Materiais.tsx";
import { Painel } from "./Painel.tsx";
import { Turmas } from "./Turmas.tsx";
import { Alunos } from "./Alunos.tsx";
import { AtividadesProfessor } from "./AtividadesProfessor.tsx";

export function AreaProfessor() {
  const { usuario, sair } = useAuth();
  const [params, setParams] = useSearchParams();
  const [turmas, setTurmas] = useState<TurmaDoProfessor[] | null>(null);
  const navegar = useNavigate();
  const local = useLocation();
  const [turma, setTurma] = useState<Turma | null>(null);
  const [novaAberta, setNovaAberta] = useState(false);
  const turmaId = params.get("turma");

  const carregarTurmas = useCallback(async () => {
    const r = await api<{ turmas: TurmaDoProfessor[] }>("/turmas");
    setTurmas(r.turmas);
    return r.turmas;
  }, []);

  const carregarTurma = useCallback(async () => {
    if (!turmaId) return;
    const r = await api<{ turma: Turma }>(`/turmas/${turmaId}`);
    setTurma(r.turma);
  }, [turmaId]);

  useEffect(() => {
    carregarTurmas().then((ts) => {
      if (!turmaId && ts[0]) setParams({ turma: ts[0].id }, { replace: true });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    carregarTurma().catch(() => setTurma(null));
  }, [carregarTurma]);

  // Recarrega a lista (contagens do cartão) e a turma aberta depois de uma mudança.
  const atualizar = useCallback(async () => {
    await carregarTurmas();
    await carregarTurma();
  }, [carregarTurmas, carregarTurma]);
  const abrir = (id: string, pagina = "") => navegar(`/professor${pagina ? "/" + pagina : ""}?turma=${id}`);

  if (turmas === null) return <Carregando />;
  const qs = turmaId ? `?turma=${turmaId}` : "";
  const naGestao = local.pathname.startsWith("/professor/turmas");
  const link = ({ isActive }: { isActive: boolean }) =>
    `block rounded-lg px-3.5 py-2.5 text-[16px] transition ${isActive ? "bg-tinta-2 font-semibold text-white" : "text-[#cfcfc8] hover:bg-tinta-2"}`;

  return (
    <div className="flex min-h-full flex-col lg:flex-row">
      <aside className="bg-tinta text-white lg:sticky lg:top-0 lg:h-screen lg:w-[240px] lg:shrink-0">
        <nav aria-label="Área do professor" className="flex h-full flex-col gap-6 p-5">
          <Logo claro />
          <ul className="flex gap-1 overflow-x-auto lg:flex-col">
            {(
              [
                ["/professor/turmas", "Minhas turmas", false],
                ["/professor", "Materiais e tutor", true],
                ["/professor/atividades", "Atividades", false],
                ["/professor/alunos", "Alunos", false],
                ["/professor/painel", "Painel da turma", false],
              ] as const
            ).map(([to, rotulo, end]) => (
              <li key={to} className="shrink-0">
                <NavLink end={end} to={`${to}${qs}`} className={link}>
                  {rotulo}
                </NavLink>
              </li>
            ))}
          </ul>
          {turmas.length > 0 && (
            <div>
              <label htmlFor="turma-sel" className="text-[12px] font-semibold uppercase tracking-wider text-[#a9a9a2]">
                Turma
              </label>
              <select
                id="turma-sel"
                className="mt-1 w-full rounded-lg border border-[#444] bg-tinta-2 px-2.5 py-2 text-[15px] text-white"
                value={turmaId ?? ""}
                onChange={(e) => setParams({ turma: e.target.value })}
              >
                {turmas.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nome}
                    {t.status === "arquivada" ? " (arquivada)" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
          <button className="text-left text-[15px] text-[#cfcfc8] underline-offset-2 hover:underline" onClick={() => setNovaAberta(true)}>
            + Nova turma
          </button>
          <div className="mt-auto hidden items-center justify-between border-t border-[#333] pt-3 text-[14px] text-[#a9a9a2] lg:flex">
            <span className="truncate">{usuario?.nome}</span>
            <button onClick={sair} className="font-medium text-white hover:underline">
              Sair
            </button>
          </div>
        </nav>
      </aside>
      <main className="min-w-0 flex-1 px-4 py-6 sm:px-10 sm:py-10">
        {turmas.length === 0 ? (
          <div className="mx-auto max-w-lg rounded-2xl border border-borda bg-white p-8 text-center">
            <h1 className="font-display text-[26px] font-bold">Crie sua primeira turma</h1>
            <p className="mt-2 text-suave">Depois envie o PDF da aula e compartilhe o código com os alunos.</p>
            <Botao className="mt-5" onClick={() => setNovaAberta(true)}>
              Criar turma
            </Botao>
          </div>
        ) : naGestao ? (
          <Turmas turmas={turmas} turmaAtual={turmaId} abrir={abrir} recarregar={atualizar} novaTurma={() => setNovaAberta(true)} />
        ) : !turma ? (
          <Carregando />
        ) : (
          <Routes>
            <Route index element={<Materiais turma={turma} recarregar={atualizar} />} />
            <Route path="atividades" element={<AtividadesProfessor turma={turma} aoMudar={carregarTurmas} />} />
            <Route path="alunos" element={<Alunos turma={turma} aoMudar={carregarTurmas} />} />
            <Route path="painel" element={<Painel turma={turma} />} />
          </Routes>
        )}
        <div className="mt-10 flex justify-end lg:hidden">
          <Botao variante="contorno" onClick={sair}>
            Sair
          </Botao>
        </div>
      </main>
      <NovaTurma
        aberta={novaAberta}
        aoFechar={() => setNovaAberta(false)}
        aoCriar={async (t) => {
          setNovaAberta(false);
          await carregarTurmas();
          abrir(t.id);
        }}
      />
    </div>
  );
}

function NovaTurma({ aberta, aoFechar, aoCriar }: { aberta: boolean; aoFechar: () => void; aoCriar: (t: Turma) => void }) {
  const [f, setF] = useState({ nome: "", disciplina: "", topico_inicial: "", modo: "puro" as "puro" | "guiado", n: 3 });
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  async function enviar(e: FormEvent) {
    e.preventDefault();
    setEnviando(true);
    setErro(null);
    try {
      const r = await api<{ turma: Turma }>("/turmas", { body: f });
      aoCriar(r.turma);
    } catch (x) {
      setErro(x instanceof ErroApi ? x.message : "Não foi possível criar a turma.");
    } finally {
      setEnviando(false);
    }
  }
  return (
    <Modal titulo="Nova turma" aberto={aberta} aoFechar={aoFechar}>
      <form onSubmit={enviar} className="flex flex-col gap-4">
        <Campo rotulo="Nome da turma" id="nt-nome">
          <input id="nt-nome" className={classeInput} placeholder="Biologia · 2º ano B" value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} required />
        </Campo>
        <Campo rotulo="Disciplina" id="nt-disc">
          <input id="nt-disc" className={classeInput} placeholder="Biologia" value={f.disciplina} onChange={(e) => setF({ ...f, disciplina: e.target.value })} required />
        </Campo>
        <Campo rotulo="Primeiro tópico" id="nt-top">
          <input id="nt-top" className={classeInput} placeholder="Fotossíntese" value={f.topico_inicial} onChange={(e) => setF({ ...f, topico_inicial: e.target.value })} required />
        </Campo>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-[14px] font-medium">Modo do tutor</legend>
          {(["puro", "guiado"] as const).map((m) => (
            <label key={m} className="flex items-center gap-2 text-[15px]">
              <input type="radio" name="nt-modo" checked={f.modo === m} onChange={() => setF({ ...f, modo: m })} />
              {m === "puro" ? "Socrático puro" : "Socrático com liberação guiada"}
            </label>
          ))}
        </fieldset>
        {erro && <Aviso tipo="erro">{erro}</Aviso>}
        <Botao type="submit" carregando={enviando}>
          Criar turma
        </Botao>
      </form>
    </Modal>
  );
}
