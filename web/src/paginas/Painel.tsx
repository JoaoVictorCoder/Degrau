import { useEffect, useState } from "react";
import { api, ErroApi, type Relatorio, type Turma } from "../api.ts";
import { Aviso, Carregando, SeloDemo } from "../ui.tsx";

function dia(d: Date) {
  return d.toISOString().slice(0, 10);
}

/** Cor por faixa de dificuldade, sempre acompanhada do número (nunca só cor). */
function corBarra(pct: number) {
  if (pct >= 50) return "bg-barra-alta";
  if (pct >= 30) return "bg-barra-media";
  return "bg-barra-baixa";
}

export function Painel({ turma }: { turma: Turma }) {
  const [topico, setTopico] = useState<string>(turma.topicos[0]?.id ?? "");
  const [periodo, setPeriodo] = useState<"7" | "30" | "tudo">("7");
  const [dados, setDados] = useState<"simulados" | "reais" | undefined>(undefined);
  const [rel, setRel] = useState<Relatorio | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [tabela, setTabela] = useState(false);

  useEffect(() => {
    const fim = new Date(Date.now() + 86_400_000);
    const ini = periodo === "tudo" ? new Date("2020-01-01") : new Date(fim.getTime() - Number(periodo) * 86_400_000);
    const q = new URLSearchParams({ inicio: dia(ini), fim: dia(fim) });
    if (topico) q.set("topico_id", topico);
    if (dados) q.set("dados", dados);
    setErro(null);
    api<{ relatorio: Relatorio }>(`/turmas/${turma.id}/relatorio?${q}`)
      .then((r) => setRel(r.relatorio))
      .catch((x) => setErro(x instanceof ErroApi ? x.message : "Não foi possível carregar o painel."));
  }, [turma.id, topico, periodo, dados]);

  const nomeTopico = turma.topicos.find((t) => t.id === topico)?.nome ?? "todos os tópicos";
  const topo = rel?.conceitos.find((c) => c.pct_dificuldade !== null && c.n >= 5);

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-[15px] text-suave">
            {turma.nome} · tópico {nomeTopico}
          </p>
          <h1 className="mt-1 font-display text-[28px] leading-tight font-bold sm:text-[32px]">
            {topo ? `${capital(topo.nome)} concentra a maior dificuldade` : "Painel da turma"}
          </h1>
          {topo && (
            <p className="mt-1 text-[15px] text-suave">
              {topo.pct_dificuldade}% das respostas avaliadas sobre {topo.nome} indicam que o aluno ainda não entendeu · n={topo.n} · {topo.alunos}{" "}
              alunos. Não significa que {topo.pct_dificuldade}% da turma errou.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[14px]">
          <label className="sr-only" htmlFor="f-topico">
            Tópico
          </label>
          <select id="f-topico" value={topico} onChange={(e) => setTopico(e.target.value)} className="rounded-lg border border-borda bg-white px-3 py-2">
            {turma.topicos.map((t) => (
              <option key={t.id} value={t.id}>
                {t.nome}
              </option>
            ))}
            <option value="">Todos os tópicos</option>
          </select>
          <label className="sr-only" htmlFor="f-periodo">
            Período
          </label>
          <select id="f-periodo" value={periodo} onChange={(e) => setPeriodo(e.target.value as typeof periodo)} className="rounded-lg border border-borda bg-white px-3 py-2">
            <option value="7">Últimos 7 dias</option>
            <option value="30">Últimos 30 dias</option>
            <option value="tudo">Todo o período</option>
          </select>
          {rel && rel.disponivel.simulados && rel.disponivel.reais && (
            <div role="radiogroup" aria-label="Origem dos dados" className="flex rounded-lg bg-borda-2 p-0.5">
              {(["reais", "simulados"] as const).map((d) => (
                <button
                  key={d}
                  role="radio"
                  aria-checked={rel.dados === d}
                  onClick={() => setDados(d)}
                  className={`rounded-md px-3 py-1.5 ${rel.dados === d ? "bg-white font-semibold shadow-sm" : "text-suave"}`}
                >
                  {d === "reais" ? "Uso real" : "Fictícios"}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {erro && (
        <div className="mt-6">
          <Aviso tipo="erro">{erro}</Aviso>
        </div>
      )}
      {!rel && !erro && <Carregando />}
      {rel && (
        <>
          <p className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-suave">
            {rel.dados === "simulados" && <SeloDemo />}
            <span>
              {rel.dados === "simulados" ? "Dados fictícios do seed" : "Uso real"} · {rel.periodo.inicio} a {rel.periodo.fim} (fim exclusivo, {rel.periodo.fuso}) ·
              atualizado às {new Date(rel.atualizado_em).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
            </span>
          </p>

          <div className="mt-5 grid gap-4 sm:grid-cols-3">
            <Cartao titulo="Sessões de dúvida" valor={String(rel.resumo.sessoes)} nota={`${rel.resumo.alunos_ativos} alunos`} />
            <Cartao
              titulo="Resolvidas pelo aluno"
              valor={rel.resumo.pct_resolvidas === null ? "—" : `${rel.resumo.pct_resolvidas}%`}
              nota={`${rel.resumo.resolvidas} confirmadas pelo próprio aluno`}
            />
            <Cartao titulo="Alunos para apoio" valor={String(rel.resumo.alunos_em_apoio)} destaque={rel.resumo.alunos_em_apoio > 0} nota="sinais da última semana" />
          </div>

          <div className="mt-5 grid gap-5 lg:grid-cols-[1.35fr_1fr]">
            <section aria-labelledby="mapa-titulo" className="rounded-2xl border border-borda bg-white p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 id="mapa-titulo" className="text-[18px] font-semibold">
                    Mapa de conceitos
                  </h2>
                  <p className="text-[14px] text-suave">% das respostas avaliadas em que o aluno ainda não entendeu</p>
                </div>
                <button className="shrink-0 text-[13px] font-medium text-anil hover:underline" onClick={() => setTabela(!tabela)} aria-pressed={tabela}>
                  {tabela ? "Ver barras" : "Ver como tabela"}
                </button>
              </div>
              {rel.conceitos.length === 0 ? (
                <p className="mt-5 text-[15px] text-suave">Sem dados no período.</p>
              ) : tabela ? (
                <table className="mt-4 w-full text-left text-[14px]">
                  <caption className="sr-only">Dificuldade por conceito</caption>
                  <thead className="text-suave">
                    <tr>
                      <th className="py-1.5 font-medium">Conceito</th>
                      <th className="py-1.5 font-medium">Dificuldade</th>
                      <th className="py-1.5 font-medium">Não entendeu / avaliadas</th>
                      <th className="py-1.5 font-medium">Alunos</th>
                      <th className="py-1.5 font-medium">Inconclusivas</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rel.conceitos.map((c) => (
                      <tr key={c.id} className="border-t border-borda-2">
                        <td className="py-2">{c.nome}</td>
                        <td className="py-2 font-semibold">{c.pct_dificuldade === null ? "sem dados" : `${c.pct_dificuldade}%`}</td>
                        <td className="py-2">
                          {c.falsas} / {c.n}
                        </td>
                        <td className="py-2">{c.alunos}</td>
                        <td className="py-2">{c.desconhecidas}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <ul className="mt-4 flex flex-col gap-3.5">
                  {rel.conceitos.map((c) => (
                    <li key={c.id} className="grid grid-cols-[minmax(90px,140px)_1fr_auto] items-center gap-3">
                      <span className="truncate text-[15px]">{capital(c.nome)}</span>
                      <span className="h-3 overflow-hidden rounded-full bg-borda-2" aria-hidden="true">
                        {c.pct_dificuldade !== null && (
                          <span className={`block h-full rounded-full ${corBarra(c.pct_dificuldade)}`} style={{ width: `${Math.max(2, c.pct_dificuldade)}%` }} />
                        )}
                      </span>
                      <span className="w-[86px] text-right text-[15px] font-semibold">
                        {c.pct_dificuldade === null ? "sem dados" : `${c.pct_dificuldade}%`}
                        <span className="block text-[12px] font-normal text-suave">n={c.n}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-4 border-t border-borda-2 pt-3 text-[13px] text-suave">
                Cobertura das análises: {rel.cobertura.pct === null ? "—" : `${rel.cobertura.pct}%`} ({rel.cobertura.conhecidas} de {rel.cobertura.avaliaveis}{" "}
                respostas). {rel.cobertura.desconhecidas} inconclusivas ficaram fora do cálculo.
              </p>
            </section>

            <section aria-labelledby="insight-titulo" className="h-fit rounded-2xl bg-tinta p-6 text-white">
              <h2 id="insight-titulo" className="text-[13px] font-semibold uppercase tracking-wider text-[#bdbdb6]">
                Sugestão da semana
              </h2>
              {rel.insight ? (
                <>
                  <p className="mt-3 text-[17px] leading-relaxed">{rel.insight.texto}</p>
                  <p className="mt-4 text-[13px] text-[#a9a9a2]">{rel.insight.fonte} Você decide se ela faz sentido.</p>
                </>
              ) : (
                <p className="mt-3 text-[16px] text-[#d6d6cf]">Ainda não há amostra suficiente para uma sugestão (mínimo de 5 respostas por conceito).</p>
              )}
            </section>
          </div>

          <div className="mt-5 grid gap-5 lg:grid-cols-[1.35fr_1fr]">
            <section aria-labelledby="faq-titulo" className="rounded-2xl border border-borda bg-white p-5">
              <h2 id="faq-titulo" className="text-[18px] font-semibold">
                Perguntas frequentes
              </h2>
              {rel.faq.length === 0 ? (
                <p className="mt-3 text-[15px] text-suave">Nenhuma pergunta repetida no período.</p>
              ) : (
                <ul className="mt-3 flex flex-col gap-3">
                  {rel.faq.map((f, i) => (
                    <li key={i} className="grid grid-cols-[92px_1fr] gap-3 text-[15px]">
                      <span className="font-semibold text-anil">
                        {f.alunos} {f.alunos === 1 ? "aluno" : "alunos"}
                        {f.mensagens !== f.alunos && <span className="block text-[12px] font-normal text-suave">{f.mensagens} mensagens</span>}
                      </span>
                      <span>
                        “{f.exemplo}”{f.conceito && <span className="block text-[12px] text-suave">{f.conceito}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-4 text-[12px] text-suave">Exemplos anonimizados. Agrupamento por conceito e texto normalizado.</p>
            </section>

            <section aria-labelledby="apoio-titulo" className="h-fit rounded-2xl border border-borda bg-white p-5">
              <h2 id="apoio-titulo" className="text-[18px] font-semibold">
                Alunos para apoio
              </h2>
              {rel.apoio.length === 0 ? (
                <p className="mt-3 text-[15px] text-suave">Nenhum sinal de apoio no período.</p>
              ) : (
                <ul className="mt-2 divide-y divide-borda-2">
                  {rel.apoio.map((a) => (
                    <li key={a.aluno_id} className="py-2.5">
                      <p className="text-[15px] font-semibold">{a.nome}</p>
                      <p className="text-[14px] text-alerta">{a.motivo}</p>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-[12px] text-suave">
                Sinal para orientar apoio, visível só para você. Não é nota, diagnóstico nem punição.
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}

function Cartao({ titulo, valor, nota, destaque }: { titulo: string; valor: string; nota?: string; destaque?: boolean }) {
  return (
    <div className="rounded-2xl border border-borda bg-white px-5 py-4">
      <p className="text-[15px] text-suave">{titulo}</p>
      <p className={`mt-1 font-display text-[30px] font-bold ${destaque ? "text-alerta" : ""}`}>{valor}</p>
      {nota && <p className="text-[13px] text-suave">{nota}</p>}
    </div>
  );
}

function capital(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
