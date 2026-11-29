import { useCallback, useEffect, useState } from "react";
import { api, ErroApi, formatarPrazo, SITUACAO_ATIVIDADE, type AtividadeDoAluno, type SessaoDetalhe, type Turma } from "../api.ts";
import { Aviso, Botao, Carregando, Pill } from "../ui.tsx";

/** Atividades da turma para o aluno: cada uma é resolvida com o tutor. */
export function AtividadesAluno({ turma, aoAbrir }: { turma: Turma; aoAbrir: (s: { id: string; topico_id: string }) => void }) {
  const [atividades, setAtividades] = useState<AtividadeDoAluno[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [abrindo, setAbrindo] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    const r = await api<{ atividades: AtividadeDoAluno[] }>(`/turmas/${turma.id}/atividades`);
    setAtividades(r.atividades);
  }, [turma.id]);
  useEffect(() => {
    setAtividades(null);
    carregar().catch((x) => setErro(x instanceof ErroApi ? x.message : "Não foi possível carregar as atividades."));
  }, [carregar]);

  async function abrir(a: AtividadeDoAluno) {
    setAbrindo(a.id);
    setErro(null);
    try {
      // Retoma a sessão em andamento ou abre uma nova para a atividade.
      const r = await api<{ sessao: SessaoDetalhe }>("/sessoes", { body: { turma_id: turma.id, atividade_id: a.id } });
      aoAbrir({ id: r.sessao.id, topico_id: r.sessao.topico_id });
    } catch (x) {
      setErro(x instanceof ErroApi ? x.message : "Não foi possível abrir a atividade.");
      setAbrindo(null);
    }
  }

  const pendentes = atividades?.filter((a) => a.situacao !== "resolvida" && a.status === "publicada") ?? [];
  const feitas = atividades?.filter((a) => a.situacao === "resolvida" || a.status === "encerrada") ?? [];

  const cartao = (a: AtividadeDoAluno) => {
    const prazo = formatarPrazo(a.prazo);
    const sit = SITUACAO_ATIVIDADE[a.situacao];
    const rotulo =
      a.situacao === "em_andamento" ? "Continuar" : a.situacao === "resolvida" ? "Resolver de novo" : a.situacao === "encerrada_sem_resolucao" ? "Tentar de novo" : "Começar";
    const fechada = a.status === "encerrada" && a.situacao !== "em_andamento";
    return (
      <li key={a.id} className="flex flex-col rounded-2xl border border-borda bg-white p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tipo={sit.tipo}>{sit.rotulo}</Pill>
          {prazo && (
            <span className={`text-[13px] font-semibold ${prazo.atrasada && a.situacao !== "resolvida" ? "text-alerta" : "text-suave"}`}>
              Prazo {prazo.texto}
              {prazo.atrasada && a.situacao !== "resolvida" ? " · vencido" : ""}
            </span>
          )}
          {a.status === "encerrada" && <Pill tipo="neutro">Encerrada pelo professor</Pill>}
        </div>
        <h2 className="mt-2 font-display text-[19px] leading-snug font-bold">{a.titulo}</h2>
        <p className="text-[14px] text-suave">Tópico {a.topico}</p>
        <p className="mt-2 line-clamp-4 whitespace-pre-line text-[15px]">{a.enunciado}</p>
        <div className="mt-auto pt-4">
          {fechada ? (
            <p className="text-[14px] text-suave">Esta atividade não aceita novas tentativas.</p>
          ) : !a.tem_material ? (
            <p className="text-[14px] text-suave">O material deste tópico ainda está em preparo.</p>
          ) : (
            <Botao variante={a.situacao === "resolvida" ? "contorno" : "primario"} carregando={abrindo === a.id} onClick={() => abrir(a)}>
              {rotulo}
            </Botao>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-4xl">
        <p className="text-[15px] text-suave">{turma.nome}</p>
        <h1 className="font-display text-[28px] font-bold">Atividades</h1>
        <p className="mt-1 text-[15px] text-suave">
          Você resolve cada atividade com o tutor: ele dá pistas com o material da aula, sem entregar a resposta. A atividade fica resolvida quando você
          confirma que entendeu.
        </p>
        {erro && (
          <div className="mt-4">
            <Aviso tipo="erro">{erro}</Aviso>
          </div>
        )}
        {!atividades ? (
          <Carregando />
        ) : atividades.length === 0 ? (
          <div className="mt-6 rounded-2xl border border-borda bg-white p-6 text-suave">O professor ainda não publicou atividades nesta turma.</div>
        ) : (
          <>
            <h2 className="mt-6 text-[16px] font-semibold">Para fazer ({pendentes.length})</h2>
            {pendentes.length === 0 ? (
              <p className="mt-2 text-[15px] text-suave">Tudo em dia nesta turma.</p>
            ) : (
              <ul className="mt-3 grid gap-4 md:grid-cols-2">{pendentes.map(cartao)}</ul>
            )}
            {feitas.length > 0 && (
              <>
                <h2 className="mt-8 text-[16px] font-semibold">Concluídas e encerradas ({feitas.length})</h2>
                <ul className="mt-3 grid gap-4 md:grid-cols-2">{feitas.map(cartao)}</ul>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
