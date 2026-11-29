import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { api, ErroApi, type Material, type Turma } from "../api.ts";
import { Aviso, Botao, Campo, classeInput, Modal, Pill, SeloDemo } from "../ui.tsx";

const STATUS: Record<Material["status"], { rotulo: string; tipo: "ok" | "atencao" | "alerta" | "neutro" }> = {
  recebido: { rotulo: "Na fila", tipo: "atencao" },
  processando: { rotulo: "Processando…", tipo: "atencao" },
  pronto: { rotulo: "Pronto", tipo: "ok" },
  erro: { rotulo: "Erro", tipo: "alerta" },
  retirado: { rotulo: "Retirado", tipo: "neutro" },
};

export function Materiais({ turma, recarregar }: { turma: Turma; recarregar: () => Promise<void> }) {
  const [materiais, setMateriais] = useState<Material[]>([]);
  const [aviso, setAviso] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const [conceitosAberto, setConceitosAberto] = useState(false);

  const carregar = useCallback(async () => {
    const r = await api<{ materiais: Material[] }>(`/turmas/${turma.id}/materiais`);
    setMateriais(r.materiais);
    return r.materiais;
  }, [turma.id]);

  // Acompanha a ingestão sem recarregar a aplicação (RF-12).
  useEffect(() => {
    let vivo = true;
    let t: ReturnType<typeof setTimeout>;
    const ciclo = async () => {
      const ms = await carregar().catch(() => []);
      if (vivo && ms.some((m) => m.status === "recebido" || m.status === "processando")) t = setTimeout(ciclo, 1500);
      else if (vivo) recarregar();
    };
    ciclo();
    return () => {
      vivo = false;
      clearTimeout(t);
    };
  }, [carregar, recarregar]);

  const conceitosPorTopico = new Map<string, Set<string>>();
  for (const m of materiais.filter((m) => m.status === "pronto")) {
    const s = conceitosPorTopico.get(m.topico) ?? new Set();
    m.conceitos.forEach((c) => s.add(c));
    conceitosPorTopico.set(m.topico, s);
  }

  async function acao(m: Material, tipo: "reprocessar" | "retirar") {
    if (tipo === "retirar" && !window.confirm(`Retirar “${m.titulo}”? O tutor deixa de usá-lo imediatamente; o histórico é preservado.`)) return;
    try {
      if (tipo === "reprocessar") await api(`/materiais/${m.id}/reprocessar`, { method: "POST" });
      else await api(`/materiais/${m.id}`, { method: "DELETE" });
      await carregar();
      if (tipo === "reprocessar") setTimeout(() => carregar(), 1500);
    } catch (x) {
      setAviso({ tipo: "erro", texto: x instanceof ErroApi ? x.message : "Falha na ação." });
    }
  }

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-[15px] text-suave">Turma</p>
          <h1 className="font-display text-[32px] leading-tight font-bold">{turma.nome}</h1>
          {turma.demo && (
            <div className="mt-1">
              <SeloDemo />
            </div>
          )}
        </div>
        <Convite turma={turma} recarregar={recarregar} />
      </div>

      {aviso && (
        <div className="mt-5">
          <Aviso tipo={aviso.tipo}>{aviso.texto}</Aviso>
        </div>
      )}

      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_340px]">
        <section aria-labelledby="mat-titulo" className="min-w-0">
          <h2 id="mat-titulo" className="text-[20px] font-semibold">
            Materiais da turma
          </h2>
          <Envio turma={turma} aoEnviar={async (texto) => {
            setAviso({ tipo: "ok", texto });
            await carregar();
            setTimeout(() => carregar(), 1200);
          }} aoErro={(texto) => setAviso({ tipo: "erro", texto })} />

          <div className="mt-4 overflow-x-auto rounded-xl border border-borda bg-white">
            <table className="w-full min-w-[560px] text-left text-[15px]">
              <thead className="border-b border-borda-2 text-[14px] text-suave">
                <tr>
                  <th className="px-4 py-3 font-medium">Material</th>
                  <th className="px-4 py-3 font-medium">Tópico</th>
                  <th className="px-4 py-3 font-medium">Páginas</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">
                    <span className="sr-only">Ações</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {materiais.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-suave">
                      Nenhum material ainda. Envie o PDF da aula para o tutor começar.
                    </td>
                  </tr>
                )}
                {materiais.map((m) => (
                  <tr key={m.id} className="border-b border-borda-2 last:border-0">
                    <td className="px-4 py-3 font-semibold">
                      {m.titulo}
                      {m.versao > 1 && <span className="ml-1 text-[13px] font-normal text-suave">v{m.versao}</span>}
                      {m.status === "erro" && m.erro_mensagem && <p className="mt-1 text-[13px] font-normal text-alerta">{m.erro_mensagem}</p>}
                    </td>
                    <td className="px-4 py-3">{m.topico}</td>
                    <td className="px-4 py-3">{m.paginas ?? "—"}</td>
                    <td className="px-4 py-3">
                      <Pill tipo={STATUS[m.status].tipo}>{STATUS[m.status].rotulo}</Pill>
                      {(m.status === "processando" || m.status === "recebido") && m.etapa && (
                        <span className="mt-1 block text-[12px] text-suave">{m.etapa}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {m.status === "erro" && (
                        <Botao variante="fantasma" className="min-h-8 px-2 text-[14px]" onClick={() => acao(m, "reprocessar")}>
                          Reprocessar
                        </Botao>
                      )}
                      {m.status !== "retirado" && (
                        <Botao variante="fantasma" className="min-h-8 px-2 text-[14px] text-alerta hover:bg-alerta-fundo" onClick={() => acao(m, "retirar")}>
                          Retirar
                        </Botao>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {[...conceitosPorTopico.entries()].map(([t, cs]) => (
            <p key={t} className="mt-3 text-[15px] text-suave">
              Conceitos extraídos de “{t}”: {[...cs].join(" · ")}
            </p>
          ))}
          {conceitosPorTopico.size > 0 && (
            <button className="mt-2 text-[14px] font-medium text-anil hover:underline" onClick={() => setConceitosAberto(true)}>
              Revisar conceitos
            </button>
          )}

          <Topicos turma={turma} recarregar={recarregar} />
        </section>

        <ModoTutor turma={turma} recarregar={recarregar} />
      </div>
      <RevisarConceitos turma={turma} aberto={conceitosAberto} aoFechar={() => setConceitosAberto(false)} aoMudar={carregar} />
    </div>
  );
}

function Convite({ turma, recarregar }: { turma: Turma; recarregar: () => Promise<void> }) {
  const [copiado, setCopiado] = useState(false);
  const codigo = turma.convite?.codigo;
  async function mudar(acao: "regenerar" | "desativar") {
    const msg = acao === "regenerar" ? "Gerar um novo código? O código atual deixa de funcionar." : "Desativar o convite? Ninguém novo conseguirá entrar.";
    if (!window.confirm(msg)) return;
    await api(`/turmas/${turma.id}/convite`, { body: { acao } });
    await recarregar();
  }
  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end">
      <div className="flex items-center gap-3 rounded-xl border border-borda bg-white py-2 pr-2 pl-4">
        <span className="text-[15px] text-suave">Código de convite</span>
        <span className="font-mono text-[16px] font-bold tracking-wider">{codigo ?? "desativado"}</span>
        {codigo && (
          <Botao
            variante="suave"
            className="min-h-9 px-3"
            onClick={async () => {
              await navigator.clipboard.writeText(codigo).catch(() => {});
              setCopiado(true);
              setTimeout(() => setCopiado(false), 1800);
            }}
          >
            {copiado ? "Copiado" : "Copiar"}
          </Botao>
        )}
      </div>
      <div className="flex gap-3 text-[13px]">
        <button className="text-anil hover:underline" onClick={() => mudar("regenerar")}>
          {codigo ? "Gerar novo código" : "Reativar com novo código"}
        </button>
        {codigo && (
          <button className="text-suave hover:underline" onClick={() => mudar("desativar")}>
            Desativar
          </button>
        )}
      </div>
    </div>
  );
}

function Envio({ turma, aoEnviar, aoErro }: { turma: Turma; aoEnviar: (msg: string) => void; aoErro: (msg: string) => void }) {
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [titulo, setTitulo] = useState("");
  const [topico, setTopico] = useState(turma.topicos[0]?.id ?? "");
  const [arrastando, setArrastando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  function escolher(f: File | undefined) {
    if (!f) return;
    if (!/\.pdf$/i.test(f.name)) return aoErro("Envie um arquivo PDF com texto. Slides podem ser exportados como PDF.");
    if (f.size > 20 * 1024 * 1024) return aoErro("O arquivo passa de 20 MB.");
    setArquivo(f);
    setTitulo(f.name.replace(/\.pdf$/i, ""));
  }
  function soltar(e: DragEvent) {
    e.preventDefault();
    setArrastando(false);
    escolher(e.dataTransfer.files[0]);
  }
  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (!arquivo) return;
    setEnviando(true);
    const fd = new FormData();
    fd.append("titulo", titulo);
    fd.append("topico_id", topico);
    fd.append("arquivo", arquivo);
    try {
      const r = await api<{ duplicado: boolean }>(`/turmas/${turma.id}/materiais`, { form: fd });
      aoEnviar(r.duplicado ? "Este arquivo já estava na turma; mantivemos o registro existente." : "Material recebido. O tutor passa a usá-lo assim que ficar pronto.");
      setArquivo(null);
      if (input.current) input.current.value = "";
    } catch (x) {
      aoErro(x instanceof ErroApi ? x.message : "Falha no envio.");
    } finally {
      setEnviando(false);
    }
  }
  return (
    <div className="mt-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setArrastando(true);
        }}
        onDragLeave={() => setArrastando(false)}
        onDrop={soltar}
        className={`flex flex-col items-center rounded-xl border-2 border-dashed px-4 py-7 text-center transition ${
          arrastando ? "border-anil bg-anil-claro" : "border-[#c9c9c0] bg-papel-2"
        }`}
      >
        <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true" className="text-anil">
          <path d="M12 16V4m0 0-5 5m5-5 5 5M5 20h14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <button type="button" onClick={() => input.current?.click()} className="mt-2 text-[17px] font-semibold hover:underline">
          Arraste um PDF ou clique para enviar
        </button>
        <p className="mt-1 text-[14px] text-suave">PDF com texto · até 20 MB e 200 páginas · o tutor usa o material assim que ficar pronto</p>
        <input ref={input} type="file" accept="application/pdf,.pdf" className="sr-only" onChange={(e) => escolher(e.target.files?.[0])} aria-label="Escolher PDF" />
      </div>
      {arquivo && (
        <form onSubmit={enviar} className="mt-3 grid gap-3 rounded-xl border border-borda bg-white p-4 sm:grid-cols-[1fr_200px_auto] sm:items-end">
          <Campo rotulo="Título" id="env-titulo">
            <input id="env-titulo" className={classeInput} value={titulo} onChange={(e) => setTitulo(e.target.value)} required />
          </Campo>
          <Campo rotulo="Tópico" id="env-topico">
            <select id="env-topico" className={classeInput} value={topico} onChange={(e) => setTopico(e.target.value)}>
              {turma.topicos.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.nome}
                </option>
              ))}
            </select>
          </Campo>
          <Botao type="submit" carregando={enviando}>
            Enviar
          </Botao>
        </form>
      )}
    </div>
  );
}

function Topicos({ turma, recarregar }: { turma: Turma; recarregar: () => Promise<void> }) {
  const [novo, setNovo] = useState("");
  const [editando, setEditando] = useState<{ id: string; nome: string } | null>(null);
  async function criar(e: FormEvent) {
    e.preventDefault();
    if (!novo.trim()) return;
    await api(`/turmas/${turma.id}/topicos`, { body: { nome: novo } });
    setNovo("");
    await recarregar();
  }
  async function renomear(e: FormEvent) {
    e.preventDefault();
    if (!editando) return;
    await api(`/turmas/${turma.id}/topicos/${editando.id}`, { method: "PATCH", body: { nome: editando.nome } });
    setEditando(null);
    await recarregar();
  }
  return (
    <section aria-labelledby="top-titulo" className="mt-8">
      <h2 id="top-titulo" className="text-[18px] font-semibold">
        Tópicos
      </h2>
      <ul className="mt-2 flex flex-wrap gap-2">
        {turma.topicos.map((t) =>
          editando?.id === t.id ? (
            <li key={t.id}>
              <form onSubmit={renomear} className="flex gap-1">
                <input
                  aria-label="Novo nome do tópico"
                  className={`${classeInput} min-h-9 py-1`}
                  value={editando.nome}
                  onChange={(e) => setEditando({ ...editando, nome: e.target.value })}
                  autoFocus
                />
                <Botao type="submit" className="min-h-9 px-3 text-[14px]">
                  Salvar
                </Botao>
              </form>
            </li>
          ) : (
            <li key={t.id}>
              <button
                onClick={() => setEditando({ id: t.id, nome: t.nome })}
                className="rounded-full border border-borda bg-white px-3 py-1.5 text-[14px] hover:border-anil"
                title="Renomear (sessões e citações são preservadas)"
              >
                {t.nome} <span className="text-suave">✎</span>
              </button>
            </li>
          ),
        )}
      </ul>
      <form onSubmit={criar} className="mt-3 flex max-w-md gap-2">
        <label htmlFor="novo-topico" className="sr-only">
          Novo tópico
        </label>
        <input id="novo-topico" className={`${classeInput} min-h-10 py-2`} placeholder="Novo tópico" value={novo} onChange={(e) => setNovo(e.target.value)} />
        <Botao type="submit" variante="contorno">
          Adicionar
        </Botao>
      </form>
    </section>
  );
}

function ModoTutor({ turma, recarregar }: { turma: Turma; recarregar: () => Promise<void> }) {
  const p = turma.politica!;
  const [modo, setModo] = useState(p.modo);
  const [n, setN] = useState(p.n);
  const [msg, setMsg] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const [salvando, setSalvando] = useState(false);
  useEffect(() => {
    setModo(p.modo);
    setN(p.n);
  }, [p.modo, p.n, p.versao]);

  async function salvar() {
    setSalvando(true);
    setMsg(null);
    try {
      await api(`/turmas/${turma.id}/politica`, { method: "PATCH", body: { modo, n, versao_esperada: p.versao } });
      await recarregar();
      setMsg({ tipo: "ok", texto: "Modo salvo. Vale para as novas dúvidas; as que estão em andamento mantêm a regra com que começaram." });
    } catch (x) {
      setMsg({ tipo: "erro", texto: x instanceof ErroApi ? x.message : "Não foi possível salvar." });
    } finally {
      setSalvando(false);
    }
  }
  const opcao = (valor: "puro" | "guiado", titulo: string, desc: string) => (
    <label
      className={`block cursor-pointer rounded-xl border-2 p-4 transition ${modo === valor ? "border-anil bg-[#f3f4fe]" : "border-borda bg-white hover:border-[#c4c4bb]"}`}
    >
      <input type="radio" name="modo" value={valor} checked={modo === valor} onChange={() => setModo(valor)} className="sr-only" />
      <span className="block text-[16px] font-semibold">{titulo}</span>
      <span className="mt-1 block text-[14px] text-suave">{desc}</span>
    </label>
  );
  return (
    <aside aria-labelledby="modo-titulo" className="h-fit rounded-2xl border border-borda bg-white p-5">
      <h2 id="modo-titulo" className="text-[20px] font-semibold">
        Modo do tutor
      </h2>
      <fieldset className="mt-4 flex flex-col gap-3">
        <legend className="sr-only">Escolha o modo</legend>
        {opcao("puro", "Socrático puro", "Nunca libera a resposta; vai até o exemplo análogo (nível 3).")}
        {opcao("guiado", "Socrático com liberação", "Libera a resposta guiada (nível 4) depois de N tentativas.")}
      </fieldset>
      {modo === "guiado" && (
        <div className="mt-4">
          <Campo rotulo={`Liberar depois de N = ${n} tentativas incorretas`} id="n-tent" dica="Só respostas avaliadas como incorretas contam; pedir a resposta não conta.">
            <input id="n-tent" type="range" min={1} max={10} value={n} onChange={(e) => setN(Number(e.target.value))} className="accent-anil" />
          </Campo>
        </div>
      )}
      <Botao className="mt-5 w-full" onClick={salvar} carregando={salvando} disabled={modo === p.modo && n === p.n}>
        Salvar modo
      </Botao>
      <p className="mt-2 text-[13px] text-suave">Política atual: v{p.versao} · {p.modo === "puro" ? "puro" : `guiado, N=${p.n}`}</p>
      {msg && (
        <div className="mt-3">
          <Aviso tipo={msg.tipo}>{msg.texto}</Aviso>
        </div>
      )}
    </aside>
  );
}

function RevisarConceitos({ turma, aberto, aoFechar, aoMudar }: { turma: Turma; aberto: boolean; aoFechar: () => void; aoMudar: () => void }) {
  const [lista, setLista] = useState<{ id: string; nome: string; unificado_em: string | null; materiais: string[] }[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const carregar = useCallback(async () => {
    const r = await api<{ conceitos: typeof lista }>(`/turmas/${turma.id}/conceitos`);
    setLista(r.conceitos);
  }, [turma.id]);
  useEffect(() => {
    if (aberto) carregar();
  }, [aberto, carregar]);
  async function mudar(id: string, body: object) {
    setErro(null);
    try {
      await api(`/turmas/${turma.id}/conceitos/${id}`, { method: "PATCH", body });
      await carregar();
      aoMudar();
    } catch (x) {
      setErro(x instanceof ErroApi ? x.message : "Falha.");
    }
  }
  const ativos = lista.filter((c) => !c.unificado_em);
  return (
    <Modal titulo="Revisar conceitos da turma" aberto={aberto} aoFechar={aoFechar}>
      <p className="text-[14px] text-suave">
        A IA sugere conceitos a partir dos materiais. Renomeie ou unifique equivalentes: as contagens do painel passam a somar no conceito escolhido.
      </p>
      {erro && (
        <div className="mt-3">
          <Aviso tipo="erro">{erro}</Aviso>
        </div>
      )}
      <ul className="mt-4 flex flex-col divide-y divide-borda-2">
        {ativos.map((c) => (
          <li key={c.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
            <input
              aria-label={`Nome do conceito ${c.nome}`}
              defaultValue={c.nome}
              className={`${classeInput} min-h-9 py-1.5 sm:flex-1`}
              onBlur={(e) => e.target.value.trim() && e.target.value !== c.nome && mudar(c.id, { nome: e.target.value.trim() })}
            />
            <select
              aria-label={`Unificar ${c.nome} em`}
              className={`${classeInput} min-h-9 py-1.5 sm:w-48`}
              value=""
              onChange={(e) => e.target.value && window.confirm(`Unificar “${c.nome}” no conceito escolhido?`) && mudar(c.id, { unificar_em: e.target.value })}
            >
              <option value="">Unificar em…</option>
              {ativos
                .filter((o) => o.id !== c.id)
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.nome}
                  </option>
                ))}
            </select>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
