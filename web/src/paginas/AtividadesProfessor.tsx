import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  api,
  ErroApi,
  formatarPrazo,
  SITUACAO_ATIVIDADE,
  type AlunoNaAtividade,
  type AtividadeDoProfessor,
  type Turma,
} from "../api.ts";
import { Aviso, Botao, Campo, Carregando, classeInput, Modal, Pill, SeloDemo } from "../ui.tsx";

type Rascunho = { id?: string; titulo: string; enunciado: string; topico_id: string; prazo: string };

/** Atividades da turma: publicar, editar, encerrar e acompanhar quem já resolveu. */
export function AtividadesProfessor({ turma, aoMudar }: { turma: Turma; aoMudar: () => Promise<unknown> }) {
  const [atividades, setAtividades] = useState<AtividadeDoProfessor[] | null>(null);
  const [editando, setEditando] = useState<Rascunho | null>(null);
  const [aberta, setAberta] = useState<string | null>(null);
  const [aviso, setAviso] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);

  const carregar = useCallback(async () => {
    const r = await api<{ atividades: AtividadeDoProfessor[] }>(`/turmas/${turma.id}/atividades`);
    setAtividades(r.atividades);
  }, [turma.id]);
  useEffect(() => {
    setAtividades(null);
    setAberta(null);
    carregar().catch((x) => setAviso({ tipo: "erro", texto: x instanceof ErroApi ? x.message : "Não foi possível carregar." }));
  }, [carregar]);

  async function alternar(a: AtividadeDoProfessor) {
    const encerrar = a.status === "publicada";
    if (encerrar && !window.confirm(`Encerrar “${a.titulo}”? Quem não começou deixa de ver a atividade; quem está resolvendo pode terminar.`)) return;
    try {
      await api(`/turmas/${turma.id}/atividades/${a.id}`, { method: "PATCH", body: { status: encerrar ? "encerrada" : "publicada" } });
      await carregar();
      await aoMudar();
    } catch (x) {
      setAviso({ tipo: "erro", texto: x instanceof ErroApi ? x.message : "Não foi possível atualizar." });
    }
  }

  const novo = (): Rascunho => ({ titulo: "", enunciado: "", topico_id: turma.topicos.find((t) => t.ativo)?.id ?? "", prazo: "" });

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[15px] text-suave">{turma.nome}</p>
          <h1 className="font-display text-[32px] leading-tight font-bold">Atividades</h1>
          <p className="mt-1 max-w-2xl text-[15px] text-suave">
            O aluno resolve cada atividade com o tutor, que usa só o material do tópico escolhido e não entrega a resposta pronta.
          </p>
        </div>
        <Botao onClick={() => setEditando(novo())} disabled={turma.topicos.length === 0}>
          + Nova atividade
        </Botao>
      </div>

      {aviso && (
        <div className="mt-5">
          <Aviso tipo={aviso.tipo}>{aviso.texto}</Aviso>
        </div>
      )}

      {!atividades ? (
        <Carregando />
      ) : atividades.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-borda bg-white p-8 text-center">
          <h2 className="font-display text-[20px] font-semibold">Nenhuma atividade ainda</h2>
          <p className="mt-1 text-suave">Publique uma lista de exercícios ou uma pergunta. Os alunos veem na hora, em todas as turmas em que estão.</p>
        </div>
      ) : (
        <ul className="mt-6 flex flex-col gap-4">
          {atividades.map((a) => {
            const prazo = formatarPrazo(a.prazo);
            const pctResolveu = a.alunos ? Math.round((a.resolveram / a.alunos) * 100) : 0;
            const pctIniciou = a.alunos ? Math.round((a.iniciaram / a.alunos) * 100) : 0;
            return (
              <li key={a.id} className={`rounded-2xl border border-borda bg-white p-5 ${a.status === "encerrada" ? "opacity-75" : ""}`}>
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-display text-[20px] font-bold">{a.titulo}</h2>
                      {a.status === "encerrada" ? <Pill tipo="neutro">Encerrada</Pill> : <Pill tipo="ok">Publicada</Pill>}
                    </div>
                    <p className="mt-0.5 text-[14px] text-suave">
                      Tópico {a.topico}
                      {prazo && (
                        <>
                          {" "}
                          · prazo {prazo.texto}
                          {prazo.atrasada && a.status === "publicada" && " (vencido)"}
                        </>
                      )}
                    </p>
                    <p className="mt-2 line-clamp-3 whitespace-pre-line text-[15px]">{a.enunciado}</p>
                  </div>
                  <div className="w-full shrink-0 lg:w-72">
                    <div className="flex items-baseline justify-between text-[14px]">
                      <span className="font-semibold">
                        {a.resolveram} de {a.alunos} resolveram
                      </span>
                      <span className="text-suave">{a.iniciaram} começaram</span>
                    </div>
                    <div
                      className="relative mt-1.5 h-2.5 overflow-hidden rounded-full bg-borda-2"
                      role="img"
                      aria-label={`${a.resolveram} de ${a.alunos} alunos resolveram; ${a.iniciaram} começaram`}
                    >
                      <span className="absolute inset-y-0 left-0 bg-anil/30" style={{ width: `${pctIniciou}%` }} />
                      <span className="absolute inset-y-0 left-0 bg-anil" style={{ width: `${pctResolveu}%` }} />
                    </div>
                    {a.inclui_simulados && (
                      <div className="mt-2">
                        <SeloDemo />
                      </div>
                    )}
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap gap-2 border-t border-borda-2 pt-3">
                  <Botao variante="suave" className="min-h-9 px-3 text-[14px]" aria-expanded={aberta === a.id} onClick={() => setAberta(aberta === a.id ? null : a.id)}>
                    {aberta === a.id ? "Ocultar alunos" : "Ver alunos"}
                  </Botao>
                  <Botao
                    variante="fantasma"
                    className="min-h-9 px-3 text-[14px]"
                    onClick={() => setEditando({ id: a.id, titulo: a.titulo, enunciado: a.enunciado, topico_id: a.topico_id, prazo: a.prazo ?? "" })}
                  >
                    Editar
                  </Botao>
                  <Botao variante="fantasma" className="min-h-9 px-3 text-[14px]" onClick={() => alternar(a)}>
                    {a.status === "publicada" ? "Encerrar" : "Reabrir"}
                  </Botao>
                </div>
                {aberta === a.id && <AlunosDaAtividade turmaId={turma.id} atividadeId={a.id} />}
              </li>
            );
          })}
        </ul>
      )}

      <EditorAtividade
        key={editando ? (editando.id ?? "nova") : "fechado"}
        turma={turma}
        rascunho={editando}
        aoFechar={() => setEditando(null)}
        aoSalvar={async (texto) => {
          setEditando(null);
          setAviso({ tipo: "ok", texto });
          await carregar();
          await aoMudar();
        }}
      />
    </div>
  );
}

function AlunosDaAtividade({ turmaId, atividadeId }: { turmaId: string; atividadeId: string }) {
  const [alunos, setAlunos] = useState<AlunoNaAtividade[] | null>(null);
  useEffect(() => {
    api<{ alunos: AlunoNaAtividade[] }>(`/turmas/${turmaId}/atividades/${atividadeId}/alunos`).then((r) => setAlunos(r.alunos));
  }, [turmaId, atividadeId]);
  if (!alunos) return <Carregando />;
  const ordem = { encerrada_sem_resolucao: 0, em_andamento: 1, nao_iniciada: 2, resolvida: 3 } as const;
  const lista = [...alunos].sort((a, b) => ordem[a.situacao] - ordem[b.situacao] || a.nome.localeCompare(b.nome));
  return (
    <div className="mt-4 overflow-x-auto rounded-xl border border-borda-2">
      <table className="w-full min-w-[520px] text-left text-[14px]">
        <thead className="bg-papel text-suave">
          <tr>
            <th className="px-3 py-2 font-medium">Aluno</th>
            <th className="px-3 py-2 font-medium">Situação</th>
            <th className="px-3 py-2 text-right font-medium">Tentativas</th>
            <th className="px-3 py-2 text-right font-medium">Maior pista</th>
          </tr>
        </thead>
        <tbody>
          {lista.map((a) => (
            <tr key={a.id} className="border-t border-borda-2">
              <td className="px-3 py-2 font-medium">{a.nome}</td>
              <td className="px-3 py-2">
                <Pill tipo={SITUACAO_ATIVIDADE[a.situacao].tipo}>{SITUACAO_ATIVIDADE[a.situacao].rotulo}</Pill>
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{a.sessoes ? a.tentativas : "—"}</td>
              <td className="px-3 py-2 text-right tabular-nums">{a.sessoes ? `nível ${a.nivel_max}` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="border-t border-borda-2 px-3 py-2 text-[13px] text-suave">
        Encerrada sem resolver primeiro: são os alunos que mais podem precisar de você. Resolvida significa que o próprio aluno confirmou que entendeu.
      </p>
    </div>
  );
}

function EditorAtividade({
  turma,
  rascunho,
  aoFechar,
  aoSalvar,
}: {
  turma: Turma;
  rascunho: Rascunho | null;
  aoFechar: () => void;
  aoSalvar: (msg: string) => void;
}) {
  // O pai troca a key a cada abertura: o formulário sempre nasce do rascunho atual.
  const [f, setF] = useState<Rascunho | null>(rascunho);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (!f) return;
    setEnviando(true);
    setErro(null);
    const corpo = { titulo: f.titulo, enunciado: f.enunciado, topico_id: f.topico_id, prazo: f.prazo || null };
    try {
      if (f.id) await api(`/turmas/${turma.id}/atividades/${f.id}`, { method: "PATCH", body: corpo });
      else await api(`/turmas/${turma.id}/atividades`, { body: corpo });
      aoSalvar(f.id ? "Atividade atualizada." : "Atividade publicada. Os alunos da turma já podem vê-la.");
    } catch (x) {
      setErro(x instanceof ErroApi ? x.message : "Não foi possível salvar.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <Modal titulo={f?.id ? "Editar atividade" : "Nova atividade"} aberto={!!rascunho} aoFechar={aoFechar}>
      {f && (
        <form onSubmit={salvar} className="flex flex-col gap-4">
          <Campo rotulo="Título" id="at-titulo">
            <input id="at-titulo" className={classeInput} placeholder="Lista 1: fotossíntese" value={f.titulo} maxLength={120} onChange={(e) => setF({ ...f, titulo: e.target.value })} required />
          </Campo>
          <Campo rotulo="Tópico" id="at-topico" dica="O tutor usa só o material deste tópico para dar as pistas.">
            <select id="at-topico" className={classeInput} value={f.topico_id} onChange={(e) => setF({ ...f, topico_id: e.target.value })} required>
              {turma.topicos.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.nome}
                  {!t.tem_material ? " (sem material pronto)" : ""}
                </option>
              ))}
            </select>
          </Campo>
          <Campo rotulo="Enunciado" id="at-enunciado" dica="Uma ou mais questões. O aluno vê o texto e o tutor recebe como contexto.">
            <textarea
              id="at-enunciado"
              className={`${classeInput} min-h-36`}
              placeholder={"Questão 1. ...\nQuestão 2. ..."}
              value={f.enunciado}
              maxLength={4000}
              onChange={(e) => setF({ ...f, enunciado: e.target.value })}
              required
            />
          </Campo>
          <Campo rotulo="Prazo (opcional)" id="at-prazo">
            <input id="at-prazo" type="date" className={classeInput} value={f.prazo} onChange={(e) => setF({ ...f, prazo: e.target.value })} />
          </Campo>
          {erro && <Aviso tipo="erro">{erro}</Aviso>}
          <Botao type="submit" carregando={enviando}>
            {f.id ? "Salvar alterações" : "Publicar atividade"}
          </Botao>
        </form>
      )}
    </Modal>
  );
}
