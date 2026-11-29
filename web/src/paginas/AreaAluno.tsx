import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import {
  api,
  enviarMensagem,
  ErroApi,
  type Citacao,
  type SessaoDetalhe,
  formatarPrazo,
  type SessaoResumo,
  type Turma,
  type TurmaDoAluno,
} from "../api.ts";
import { AtividadesAluno } from "./AtividadesAluno.tsx";
import { useAuth } from "../App.tsx";
import { LeitorMaterial } from "../componentes/LeitorMaterial.tsx";
import { MensagemTutor } from "../componentes/MensagemTutor.tsx";
import { Aviso, Botao, Campo, Carregando, classeInput, Logo, Pill, SeloDemo } from "../ui.tsx";

const NIVEIS = ["investigação", "pista conceitual", "trecho do material", "exemplo análogo", "resolução guiada"];
const STATUS: Record<string, string> = {
  enviando: "Enviando…",
  buscando: "Procurando no material da aula…",
  avaliando: "Analisando sua mensagem…",
  gerando: "Preparando a próxima pista…",
  validando: "Conferindo a pista antes de mostrar…",
  processando: "Retomando sua mensagem…",
};
const ESTADO_SESSAO: Record<string, { rotulo: string; tipo: "ok" | "atencao" | "neutro" | "anil" }> = {
  aberta: { rotulo: "Em andamento", tipo: "anil" },
  aguardando_confirmacao: { rotulo: "Aguardando você", tipo: "atencao" },
  resolvida: { rotulo: "Resolvida", tipo: "ok" },
  encerrada_sem_resolucao: { rotulo: "Encerrada", tipo: "neutro" },
};

interface Stream {
  status: string;
  texto: string;
  pergunta: string;
  conteudoAluno: string;
  chave: string;
  erro?: string;
}

export function AreaAluno() {
  const { usuario, sair } = useAuth();
  const local = useLocation();
  const [params, setParams] = useSearchParams();
  const [turmas, setTurmas] = useState<TurmaDoAluno[] | null>(null);
  const [turma, setTurma] = useState<Turma | null>(null);
  const [sessoes, setSessoes] = useState<SessaoResumo[]>([]);
  const [sessao, setSessao] = useState<SessaoDetalhe | null>(null);
  const [aviso, setAviso] = useState<string | null>((local.state as { avisoConvite?: string } | null)?.avisoConvite ?? null);
  const [menuAberto, setMenuAberto] = useState(false);
  const [entrarAberto, setEntrarAberto] = useState(false);
  // Remonta o chat só em navegação explícita (não quando a sessão nasce no meio do envio).
  const [chaveChat, setChaveChat] = useState(0);
  const pularRetomada = useRef(false);

  const turmaId = params.get("turma");
  const topicoId = params.get("topico");
  const sessaoId = params.get("sessao");
  const verAtividades = params.get("visao") === "atividades";

  const irPara = useCallback(
    (p: { turma?: string | null; topico?: string | null; sessao?: string | null; visao?: string | null }) => {
      const n = new URLSearchParams(params);
      for (const [k, v] of Object.entries(p)) v ? n.set(k, v) : n.delete(k);
      setParams(n, { replace: false });
      setMenuAberto(false);
      if (p.turma !== undefined || p.topico !== undefined || "sessao" in p) setChaveChat((k) => k + 1);
    },
    [params, setParams],
  );

  const carregarTurmas = useCallback(async () => {
    const r = await api<{ turmas: TurmaDoAluno[] }>("/turmas");
    setTurmas(r.turmas);
    return r.turmas;
  }, []);

  useEffect(() => {
    carregarTurmas().then((ts) => {
      if (!turmaId && ts[0]) irPara({ turma: ts[0].id });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!turmaId) return;
    api<{ turma: Turma }>(`/turmas/${turmaId}`)
      .then((r) => {
        setTurma(r.turma);
        if (!topicoId) {
          const t = r.turma.topicos.find((x) => x.tem_material) ?? r.turma.topicos[0];
          if (t) irPara({ topico: t.id });
        }
      })
      .catch(() => setTurma(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turmaId]);

  const carregarSessoes = useCallback(async () => {
    if (!turmaId) return;
    const r = await api<{ sessoes: SessaoResumo[] }>(`/sessoes?turma_id=${turmaId}`);
    setSessoes(r.sessoes);
  }, [turmaId]);
  useEffect(() => {
    carregarSessoes();
  }, [carregarSessoes]);

  const carregarSessao = useCallback(async (id: string) => {
    const r = await api<{ sessao: SessaoDetalhe }>(`/sessoes/${id}`);
    setSessao(r.sessao);
    return r.sessao;
  }, []);

  useEffect(() => {
    if (sessaoId) carregarSessao(sessaoId).catch(() => setSessao(null));
    else setSessao(null);
  }, [sessaoId, carregarSessao]);

  // Ao trocar de tópico sem sessão escolhida, retoma a dúvida em andamento mais recente.
  useEffect(() => {
    if (!topicoId || sessaoId) return;
    if (pularRetomada.current) {
      pularRetomada.current = false;
      return;
    }
    const aberta = sessoes.find(
      (s) => s.topico_id === topicoId && !s.atividade_id && (s.estado === "aberta" || s.estado === "aguardando_confirmacao"),
    );
    if (aberta) irPara({ sessao: aberta.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicoId, sessoes]);

  const topico = turma?.topicos.find((t) => t.id === topicoId) ?? null;
  const turmaAtual = turmas?.find((t) => t.id === turmaId) ?? null;
  const doTopico = sessoes.filter((s) => s.topico_id === topicoId);

  if (turmas === null) return <Carregando />;

  const barraLateral = (
    <nav aria-label="Turma e tópicos" className="flex h-full flex-col gap-6 p-5">
      <div className="hidden lg:block">
        <Logo />
      </div>
      {turmas.length > 0 && (
        <div>
          <p className="text-[12px] font-semibold uppercase tracking-wider text-suave">Turma</p>
          {turmas.length > 1 ? (
            <select
              aria-label="Escolher turma"
              className={`${classeInput} mt-1 min-h-9 py-1.5 font-semibold`}
              value={turmaId ?? ""}
              onChange={(e) => irPara({ turma: e.target.value, topico: null, sessao: null })}
            >
              {turmas.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.nome}
                  {t.status === "arquivada" ? " (arquivada)" : t.atividades_pendentes ? ` · ${t.atividades_pendentes} atividade${t.atividades_pendentes > 1 ? "s" : ""}` : ""}
                </option>
              ))}
            </select>
          ) : (
            <p className="mt-1 text-[16px] font-semibold">{turma?.nome}</p>
          )}
          {turmas.length > 1 && <p className="mt-1 text-[12px] text-suave">Você está em {turmas.length} turmas.</p>}
          {turma?.demo && (
            <div className="mt-2">
              <SeloDemo />
            </div>
          )}
        </div>
      )}
      {turma && (
        <button
          onClick={() => irPara({ visao: verAtividades ? null : "atividades", sessao: null })}
          aria-current={verAtividades ? "page" : undefined}
          className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-[16px] transition ${
            verAtividades ? "bg-anil-claro font-semibold text-anil" : "border border-borda bg-white hover:bg-borda-2"
          }`}
        >
          Atividades
          {!!turmaAtual?.atividades_pendentes && (
            <span className="rounded-full bg-anil px-2 py-0.5 text-[12px] font-semibold text-white">
              {turmaAtual.atividades_pendentes}
              <span className="sr-only"> pendentes</span>
            </span>
          )}
        </button>
      )}
      {turma && (
        <div>
          <p className="text-[12px] font-semibold uppercase tracking-wider text-suave">Tópicos</p>
          <ul className="mt-2 flex flex-col gap-1">
            {turma.topicos.map((t) => (
              <li key={t.id}>
                <button
                  onClick={() => irPara({ topico: t.id, sessao: null, visao: null })}
                  aria-current={t.id === topicoId && !verAtividades ? "page" : undefined}
                  className={`w-full rounded-lg px-3 py-2.5 text-left text-[16px] transition ${
                    t.id === topicoId && !verAtividades ? "bg-anil-claro font-semibold text-anil" : "hover:bg-borda-2"
                  }`}
                >
                  {t.nome}
                  {!t.tem_material && <span className="block text-[12px] font-normal text-suave">material em preparo</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {doTopico.length > 0 && !verAtividades && (
        <div className="min-h-0 flex-1 overflow-auto">
          <p className="text-[12px] font-semibold uppercase tracking-wider text-suave">Minhas dúvidas</p>
          <ul className="mt-2 flex flex-col gap-1">
            {doTopico.slice(0, 12).map((s) => (
              <li key={s.id}>
                <button
                  onClick={() => irPara({ sessao: s.id, visao: null })}
                  aria-current={s.id === sessaoId ? "page" : undefined}
                  className={`w-full rounded-lg px-3 py-2 text-left text-[14px] ${s.id === sessaoId ? "bg-white shadow-sm" : "hover:bg-borda-2"}`}
                >
                  <span className="line-clamp-2">
                    {s.atividade_titulo ? (
                      <>
                        <span className="font-semibold">Atividade:</span> {s.atividade_titulo}
                      </>
                    ) : (
                      (s.pergunta_inicial ?? "Nova dúvida")
                    )}
                  </span>
                  <span className="mt-1 block">
                    <Pill tipo={ESTADO_SESSAO[s.estado]!.tipo}>{ESTADO_SESSAO[s.estado]!.rotulo}</Pill>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-auto flex flex-col gap-2">
        {topico && !verAtividades && (
          <Botao variante="contorno" onClick={() => {
              pularRetomada.current = true;
              setSessao(null);
              irPara({ sessao: null });
            }} disabled={!topico.tem_material}>
            + Nova dúvida
          </Botao>
        )}
        <button className="text-left text-[14px] text-anil underline-offset-2 hover:underline" onClick={() => setEntrarAberto(true)}>
          Entrar em outra turma
        </button>
        <div className="flex items-center justify-between border-t border-borda-2 pt-3 text-[14px] text-suave">
          <span className="truncate">{usuario?.nome}</span>
          <button onClick={sair} className="font-medium text-texto hover:underline">
            Sair
          </button>
        </div>
      </div>
    </nav>
  );

  return (
    <div className="flex h-full flex-col lg:flex-row">
      <header className="flex items-center justify-between border-b border-borda-2 bg-papel-2 px-4 py-3 lg:hidden">
        <Logo />
        <Botao variante="contorno" aria-expanded={menuAberto} onClick={() => setMenuAberto(!menuAberto)} className="min-h-9 px-3 text-[14px]">
          {menuAberto ? "Fechar" : "Tópicos"}
        </Botao>
      </header>
      <aside className={`${menuAberto ? "block" : "hidden"} border-b border-borda-2 bg-papel-2 lg:block lg:w-[260px] lg:shrink-0 lg:border-r lg:border-b-0`}>
        {barraLateral}
      </aside>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {aviso && (
          <div className="p-4">
            <Aviso tipo="atencao">
              {aviso}{" "}
              <button className="underline" onClick={() => setAviso(null)}>
                Ok
              </button>
            </Aviso>
          </div>
        )}
        {turmas.length === 0 ? (
          <EntrarNaTurma
            aoEntrar={async (t) => {
              await carregarTurmas();
              irPara({ turma: t.id, topico: null, sessao: null });
            }}
          />
        ) : verAtividades && turma ? (
          <AtividadesAluno
            key={turma.id}
            turma={turma}
            aoAbrir={async (s) => {
              await carregarSessoes();
              irPara({ visao: null, topico: s.topico_id, sessao: s.id });
            }}
          />
        ) : !topico ? (
          <Carregando />
        ) : (
          <Chat
            key={`${topicoId}-${chaveChat}`}
            turma={turma!}
            topico={topico}
            sessao={sessao}
            aoCriarSessao={async (id) => {
              const n = new URLSearchParams(params);
              n.set("sessao", id);
              setParams(n);
              await carregarSessoes();
            }}
            aoAtualizar={async () => {
              if (sessaoId) await carregarSessao(sessaoId);
              await carregarSessoes();
              if (sessao?.atividade) await carregarTurmas();
            }}
            recarregarSessao={carregarSessao}
          />
        )}
      </main>
      {entrarAberto && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-3" onClick={() => setEntrarAberto(false)}>
          <div className="w-full max-w-md rounded-2xl bg-white" onClick={(e) => e.stopPropagation()}>
            <EntrarNaTurma
              compacto
              aoEntrar={async (t) => {
                setEntrarAberto(false);
                await carregarTurmas();
                irPara({ turma: t.id, topico: null, sessao: null });
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function EntrarNaTurma({ aoEntrar, compacto }: { aoEntrar: (t: Turma) => void; compacto?: boolean }) {
  const [codigo, setCodigo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  async function enviar(e: FormEvent) {
    e.preventDefault();
    setEnviando(true);
    setErro(null);
    try {
      const r = await api<{ turma: Turma }>("/turmas/entrar", { body: { codigo } });
      aoEntrar(r.turma);
    } catch (x) {
      setErro(x instanceof ErroApi ? x.message : "Não foi possível entrar na turma.");
    } finally {
      setEnviando(false);
    }
  }
  return (
    <div className={compacto ? "p-6" : "flex flex-1 items-center justify-center p-6"}>
      <form onSubmit={enviar} className="flex w-full max-w-md flex-col gap-4">
        <h1 className="font-display text-[26px] font-bold">Entrar em uma turma</h1>
        <p className="text-[15px] text-suave">Peça o código ao seu professor. Ele só é necessário no primeiro acesso.</p>
        <Campo rotulo="Código da turma" id="codigo-turma" erro={erro}>
          <input
            id="codigo-turma"
            className={`${classeInput} font-mono uppercase tracking-wider`}
            placeholder="EX.: BIO-7K2Q"
            value={codigo}
            onChange={(e) => setCodigo(e.target.value)}
            aria-describedby={erro ? "codigo-turma-erro" : undefined}
            required
          />
        </Campo>
        <Botao type="submit" carregando={enviando}>
          Entrar na turma
        </Botao>
      </form>
    </div>
  );
}

function CartaoAtividade({
  atividade,
  semMensagens,
}: {
  atividade: NonNullable<SessaoDetalhe["atividade"]>;
  semMensagens: boolean;
}) {
  const [aberto, setAberto] = useState(true);
  const prazo = formatarPrazo(atividade.prazo);
  return (
    <section aria-label="Atividade" className="rounded-2xl border border-anil/25 bg-anil-claro p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[12px] font-semibold uppercase tracking-wider text-anil">Atividade</p>
          <h2 className="font-display text-[19px] font-bold">{atividade.titulo}</h2>
          {prazo && <p className={`text-[13px] ${prazo.atrasada ? "text-alerta" : "text-suave"}`}>Prazo {prazo.texto}{prazo.atrasada ? " · vencido" : ""}</p>}
        </div>
        <button className="text-[14px] text-anil underline-offset-2 hover:underline" aria-expanded={aberto} onClick={() => setAberto(!aberto)}>
          {aberto ? "Recolher enunciado" : "Ver enunciado"}
        </button>
      </div>
      {aberto && <p className="mt-3 whitespace-pre-line text-[16px] leading-relaxed">{atividade.enunciado}</p>}
      {semMensagens && (
        <p className="mt-3 border-t border-anil/15 pt-3 text-[15px] text-[#262d8f]">
          Comece contando o que você já sabe ou qual questão quer fazer primeiro. Eu dou pistas com o material da aula, sem entregar a resposta.
        </p>
      )}
    </section>
  );
}

function IndicadorNivel({ nivel, modo }: { nivel: number; modo: "puro" | "guiado" }) {
  const max = modo === "guiado" ? 4 : 3;
  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end">
      <p className="text-[13px] font-semibold text-suave" id="nivel-rotulo">
        Nível de pista: {nivel} de {max} ({NIVEIS[nivel]})
      </p>
      <div className="flex gap-1" role="meter" aria-labelledby="nivel-rotulo" aria-valuemin={0} aria-valuemax={max} aria-valuenow={nivel}>
        {Array.from({ length: max + 1 }, (_, i) => (
          <span key={i} className={`h-1.5 w-12 rounded-full sm:w-16 ${i <= nivel ? "bg-anil" : "bg-borda"}`} />
        ))}
      </div>
    </div>
  );
}

function Chat({
  turma,
  topico,
  sessao,
  aoCriarSessao,
  aoAtualizar,
  recarregarSessao,
}: {
  turma: Turma;
  topico: Turma["topicos"][number];
  sessao: SessaoDetalhe | null;
  aoCriarSessao: (id: string) => Promise<void>;
  aoAtualizar: () => Promise<void>;
  recarregarSessao: (id: string) => Promise<SessaoDetalhe>;
}) {
  const [texto, setTexto] = useState("");
  const [stream, setStream] = useState<Stream | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [anuncio, setAnuncio] = useState("");
  const [citacaoAberta, setCitacaoAberta] = useState<Citacao | null>(null);
  const [concluindo, setConcluindo] = useState(false);
  const fimRef = useRef<HTMLDivElement>(null);
  const entradaRef = useRef<HTMLTextAreaElement>(null);
  const sessaoAtual = useRef<string | null>(sessao?.id ?? null);
  sessaoAtual.current = sessao?.id ?? sessaoAtual.current;

  useEffect(() => {
    fimRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [sessao?.mensagens.length, stream?.texto, stream?.status]);

  const encerrada = sessao?.estado === "resolvida" || sessao?.estado === "encerrada_sem_resolucao";

  async function transmitir(sid: string, conteudo: string, chave: string) {
    setStream({ status: "enviando", texto: "", pergunta: "", conteudoAluno: conteudo, chave });
    setErro(null);
    let concluiu = false;
    try {
      await enviarMensagem(sid, conteudo, chave, (e) => {
        if (e.evento === "status") setStream((s) => s && { ...s, status: e.dados.etapa });
        if (e.evento === "delta")
          setStream((s) =>
            s && {
              ...s,
              status: "respondendo",
              texto: e.dados.campo === "texto" ? s.texto + e.dados.texto : s.texto,
              pergunta: e.dados.campo === "pergunta" ? s.pergunta + e.dados.texto : s.pergunta,
            },
          );
        if (e.evento === "done") concluiu = true;
        if (e.evento === "error") setStream((s) => s && { ...s, erro: e.dados.mensagem });
      });
    } catch (x) {
      setStream((s) => s && { ...s, erro: x instanceof ErroApi ? x.message : "A conexão caiu. Você pode reenviar com segurança." });
      if (x instanceof ErroApi && x.status >= 400 && x.status < 500 && x.status !== 409) {
        setStream(null);
        setErro(x.message);
        setTexto(conteudo);
      }
      return;
    }
    if (concluiu) {
      const s = await recarregarSessao(sid);
      const ultima = s.mensagens.at(-1);
      // Leitor de tela recebe a resposta inteira de uma vez, não token a token.
      if (ultima?.autor === "tutor") setAnuncio(`Tutor: ${ultima.conteudo.replace(/\[C\d+\]/g, "")} ${ultima.pergunta ?? ""}`);
      setStream(null);
      await aoAtualizar();
      entradaRef.current?.focus();
    } else if (!concluiu) {
      setStream((s) => s && { ...s, erro: s.erro ?? "A resposta não chegou. Reenvie com segurança: a mensagem não será duplicada." });
    }
  }

  async function enviar(e?: FormEvent) {
    e?.preventDefault();
    const conteudo = texto.trim();
    if (!conteudo || stream) return;
    setTexto("");
    let sid = sessao?.id;
    try {
      if (!sid) {
        const r = await api<{ sessao: SessaoDetalhe }>("/sessoes", { body: { turma_id: turma.id, topico_id: topico.id } });
        sid = r.sessao.id;
        sessaoAtual.current = sid;
        await aoCriarSessao(sid);
      }
    } catch (x) {
      setErro(x instanceof ErroApi ? x.message : "Não foi possível abrir a dúvida.");
      setTexto(conteudo);
      return;
    }
    await transmitir(sid, conteudo, crypto.randomUUID());
  }

  function tecla(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      enviar();
    }
  }

  async function concluir(acao: "confirmar_resolucao" | "encerrar" | "continuar") {
    if (!sessao) return;
    if (acao === "encerrar" && !window.confirm("Encerrar esta dúvida sem marcar como resolvida?")) return;
    setConcluindo(true);
    try {
      await api(`/sessoes/${sessao.id}/conclusao`, { body: { acao } });
      await aoAtualizar();
    } catch (x) {
      setErro(x instanceof ErroApi ? x.message : "Não foi possível atualizar a dúvida.");
    } finally {
      setConcluindo(false);
    }
  }

  const politica = sessao?.politica ?? { modo: turma.politica?.modo ?? "puro", n: 3, versao: 0 };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-3 border-b border-borda-2 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <div className="min-w-0">
          <h1 className="font-display text-[22px] font-bold">{topico.nome}</h1>
          <p className="truncate text-[14px] text-suave">Material: {topico.materiais ?? "aguardando publicação"}</p>
        </div>
        <div className="flex items-center gap-4">
          {sessao && <IndicadorNivel nivel={sessao.nivel} modo={politica.modo as "puro" | "guiado"} />}
          {sessao && !encerrada && (
            <Botao variante="fantasma" className="min-h-9 px-2 text-[14px]" onClick={() => concluir("encerrar")} disabled={concluindo || !!stream}>
              Encerrar
            </Botao>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8" aria-label="Conversa com o tutor">
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          {sessao?.atividade && <CartaoAtividade atividade={sessao.atividade} semMensagens={sessao.mensagens.length === 0 && !stream} />}
          {!sessao && !stream && (
            <div className="rounded-2xl border border-borda bg-white p-6">
              <h2 className="font-display text-[20px] font-semibold">Vou ajudar você a construir a resposta com pistas do material da aula.</h2>
              <p className="mt-2 text-[15px] text-suave">
                Escreva sua dúvida ou cole a questão. Eu começo perguntando o que você já sabe e, a cada tentativa, dou uma pista um
                pouco mais concreta, sempre citando a página do material.
                {politica.modo === "puro"
                  ? " Neste tópico o professor escolheu o modo socrático puro: eu não entrego a resposta pronta."
                  : ` Neste tópico, depois de ${turma.politica?.n ?? 3} tentativas, posso resolver com você passo a passo.`}
              </p>
              {!topico.tem_material && (
                <div className="mt-3">
                  <Aviso tipo="atencao">O professor ainda não publicou material pronto para este tópico. Aguarde um pouco.</Aviso>
                </div>
              )}
            </div>
          )}

          {sessao?.mensagens.map((m) =>
            m.autor === "aluno" ? (
              <div key={m.id} className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-anil px-4 py-3 text-[16px] text-white sm:max-w-[70%]">
                <span className="sr-only">Você: </span>
                {m.conteudo}
              </div>
            ) : (
              <div
                key={m.id}
                className={`max-w-[92%] rounded-2xl rounded-bl-md border bg-white px-5 py-4 sm:max-w-[80%] ${
                  m.tipo === "abstencao" ? "border-atencao/40" : "border-borda"
                }`}
              >
                <span className="sr-only">Tutor: </span>
                <MensagemTutor conteudo={m.conteudo} pergunta={m.pergunta} citacoes={m.citacoes} tipo={m.tipo} abrir={setCitacaoAberta} />
              </div>
            ),
          )}

          {stream && (
            <>
              <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-anil px-4 py-3 text-[16px] text-white opacity-80 sm:max-w-[70%]">
                {stream.conteudoAluno}
              </div>
              <div className="max-w-[92%] rounded-2xl rounded-bl-md border border-borda bg-white px-5 py-4 sm:max-w-[80%]" aria-busy="true">
                {stream.erro ? (
                  <div className="flex flex-col gap-3">
                    <Aviso tipo="erro">{stream.erro}</Aviso>
                    <div className="flex gap-2">
                      <Botao onClick={() => transmitir(sessaoAtual.current!, stream.conteudoAluno, stream.chave)}>Reenviar</Botao>
                      <Botao
                        variante="contorno"
                        onClick={async () => {
                          setStream(null);
                          await aoAtualizar();
                        }}
                      >
                        Descartar
                      </Botao>
                    </div>
                  </div>
                ) : stream.texto ? (
                  <MensagemTutor conteudo={stream.texto} pergunta={stream.pergunta || null} citacoes={[]} abrir={() => {}} />
                ) : (
                  <p className="flex items-center gap-2 text-[15px] text-suave">
                    <span className="pontinho inline-block h-2.5 w-2.5 rounded-full bg-anil" aria-hidden="true" />
                    {STATUS[stream.status] ?? "Processando…"}
                  </p>
                )}
              </div>
            </>
          )}

          {sessao?.estado === "aguardando_confirmacao" && !stream && (
            <div className="rounded-2xl border border-ok/30 bg-ok-fundo p-5">
              <p className="text-[16px] font-semibold text-ok">Parece que você entendeu!</p>
              <p className="mt-1 text-[15px] text-[#245a30]">
                A dúvida só é marcada como resolvida quando você confirmar. Se ainda tiver algo confuso, continue a conversa.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Botao onClick={() => concluir("confirmar_resolucao")} carregando={concluindo} className="bg-ok hover:bg-[#17642a]">
                  Sim, entendi e resolvi
                </Botao>
                <Botao variante="contorno" onClick={() => concluir("continuar")} disabled={concluindo}>
                  Ainda não, quero continuar
                </Botao>
              </div>
            </div>
          )}
          {encerrada && (
            <Aviso tipo={sessao!.estado === "resolvida" ? "ok" : "info"}>
              {sessao!.estado === "resolvida"
                ? "Dúvida resolvida por você. Bom trabalho!"
                : "Dúvida encerrada sem resolução. Se quiser, abra uma nova dúvida ou leve a pergunta ao professor."}
            </Aviso>
          )}
          <div ref={fimRef} />
        </div>
      </div>

      <div aria-live="polite" className="sr-only">
        {anuncio}
      </div>

      <form onSubmit={enviar} className="border-t border-borda-2 bg-papel px-4 py-4 sm:px-8">
        <div className="mx-auto flex max-w-3xl flex-col gap-2">
          {erro && <Aviso tipo="erro">{erro}</Aviso>}
          <div className="flex items-end gap-3">
            <label htmlFor="mensagem" className="sr-only">
              Sua resposta
            </label>
            <textarea
              id="mensagem"
              ref={entradaRef}
              rows={1}
              maxLength={4000}
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              onKeyDown={tecla}
              disabled={encerrada || !topico.tem_material}
              placeholder={
                encerrada
                  ? "Esta dúvida foi encerrada."
                  : sessao?.atividade && sessao.mensagens.length === 0
                    ? "O que você já pensou sobre a questão?"
                    : sessao
                      ? "Sua resposta"
                      : "Escreva sua dúvida…"
              }
              className={`${classeInput} max-h-40 min-h-12 resize-none py-3 text-[16px]`}
            />
            {!encerrada && (
              <Botao type="submit" disabled={!texto.trim() || !!stream} className="min-h-12 px-6">
                Enviar
              </Botao>
            )}
          </div>
          {texto.length > 3500 && <p className="text-right text-[13px] text-suave">{texto.length}/4000</p>}
        </div>
      </form>

      <LeitorMaterial citacao={citacaoAberta} aoFechar={() => setCitacaoAberta(null)} />
    </div>
  );
}
