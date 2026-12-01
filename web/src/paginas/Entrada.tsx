import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, ErroApi, type Usuario } from "../api.ts";
import { useAuth } from "../App.tsx";
import { Aviso, Botao, Campo, classeInput, Logo } from "../ui.tsx";

interface Demo {
  demo: boolean;
  ia?: string;
  contas?: { papel: "aluno" | "professor"; email: string; senha: string }[];
  convite?: string | null;
}

export function Entrada() {
  const { definir } = useAuth();
  const navegar = useNavigate();
  const [papel, setPapel] = useState<"aluno" | "professor">("aluno");
  const [modo, setModo] = useState<"entrar" | "criar">("entrar");
  const [nome, setNome] = useState("");
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [codigo, setCodigo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [demo, setDemo] = useState<Demo | null>(null);

  useEffect(() => {
    api<Demo>("/demo").then(setDemo).catch(() => setDemo(null));
  }, []);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    setEnviando(true);
    try {
      const r =
        modo === "entrar"
          ? await api<{ usuario: Usuario }>("/auth/login", { body: { email, senha } })
          : await api<{ usuario: Usuario }>("/auth/register", { body: { nome, email, senha, papel } });
      let avisoConvite: string | null = null;
      if (r.usuario.papel === "aluno" && codigo.trim()) {
        try {
          await api("/turmas/entrar", { body: { codigo } });
        } catch (x) {
          avisoConvite = x instanceof ErroApi ? x.message : "Não foi possível entrar na turma.";
        }
      }
      definir(r.usuario);
      navegar(r.usuario.papel === "professor" ? "/professor" : "/aluno", { state: { avisoConvite } });
    } catch (x) {
      setErro(x instanceof ErroApi ? x.message : "Não foi possível entrar.");
    } finally {
      setEnviando(false);
    }
  }

  function usarConta(c: NonNullable<Demo["contas"]>[number]) {
    setModo("entrar");
    setPapel(c.papel);
    setEmail(c.email);
    setSenha(c.senha);
    if (c.papel === "aluno" && demo?.convite) setCodigo(demo.convite);
  }

  return (
    <div className="grid min-h-full lg:grid-cols-2">
      <section className="flex flex-col justify-between bg-tinta px-6 py-8 text-white sm:px-12 lg:px-16 lg:py-14">
        <Logo claro />
        <div className="my-10 lg:my-0">
          <h1 className="font-display text-[34px] leading-[1.08] font-bold tracking-tight sm:text-[48px]">
            Não entregamos a resposta. Entregamos o caminho.
          </h1>
          <p className="mt-5 max-w-md text-[17px] leading-relaxed text-[#c9c9c2]">
            O tutor conhece o material da sua aula, conduz o aluno com perguntas e pistas graduais e mostra ao professor onde a
            turma se perde.
          </p>
        </div>
        <p className="hidden text-[15px] text-[#bdbdb6] sm:block">
          Pistas com página citada <span aria-hidden="true">&nbsp;·&nbsp;</span> Painel de dúvidas da turma
        </p>
      </section>

      <main className="flex items-center justify-center px-4 py-10 sm:px-10">
        <div className="w-full max-w-[440px]">
          <h2 className="font-display text-[30px] font-bold">{modo === "entrar" ? "Entrar" : "Criar conta"}</h2>
          <p className="mt-1 text-[16px] text-suave">
            {modo === "entrar" ? "Use sua conta de professor ou de aluno." : "Leva menos de um minuto."}
          </p>

          <div role="radiogroup" aria-label="Tipo de conta" className="mt-6 grid grid-cols-2 gap-1 rounded-xl bg-borda-2 p-1">
            {(["aluno", "professor"] as const).map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={papel === p}
                onClick={() => setPapel(p)}
                className={`min-h-11 rounded-lg text-[16px] font-semibold transition ${
                  papel === p ? "bg-white text-texto shadow-sm" : "text-suave hover:text-texto"
                }`}
              >
                {p === "aluno" ? "Sou aluno" : "Sou professor"}
              </button>
            ))}
          </div>

          <form onSubmit={enviar} className="mt-6 flex flex-col gap-4" noValidate>
            {modo === "criar" && (
              <Campo rotulo="Nome" id="nome">
                <input id="nome" className={classeInput} value={nome} onChange={(e) => setNome(e.target.value)} autoComplete="name" required />
              </Campo>
            )}
            <Campo rotulo="E-mail" id="email">
              <input
                id="email"
                type="email"
                className={classeInput}
                placeholder="voce@escola.edu.br"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
              />
            </Campo>
            <Campo rotulo="Senha" id="senha" dica={modo === "criar" ? "Mínimo de 8 caracteres." : undefined}>
              <input
                id="senha"
                type="password"
                className={classeInput}
                value={senha}
                onChange={(e) => setSenha(e.target.value)}
                autoComplete={modo === "entrar" ? "current-password" : "new-password"}
                required
              />
            </Campo>
            {papel === "aluno" && (
              <Campo rotulo="Código da turma" dica="(só no primeiro acesso)" id="codigo">
                <input
                  id="codigo"
                  className={`${classeInput} font-mono uppercase tracking-wider`}
                  placeholder="EX.: BIO-7K2Q"
                  value={codigo}
                  onChange={(e) => setCodigo(e.target.value)}
                  autoComplete="off"
                />
              </Campo>
            )}
            {erro && <Aviso tipo="erro">{erro}</Aviso>}
            <Botao type="submit" carregando={enviando} className="mt-1 min-h-12 w-full text-[16px]">
              {papel === "aluno"
                ? modo === "entrar"
                  ? "Entrar e falar com o tutor"
                  : "Criar conta e começar"
                : modo === "entrar"
                  ? "Entrar no painel"
                  : "Criar conta de professor"}
            </Botao>
          </form>

          <p className="mt-5 text-center text-[15px] text-suave">
            {modo === "entrar" ? "Ainda não tem conta? " : "Já tem conta? "}
            <button
              type="button"
              className="font-medium text-anil underline underline-offset-2"
              onClick={() => {
                setModo(modo === "entrar" ? "criar" : "entrar");
                setErro(null);
              }}
            >
              {modo === "entrar" ? "Criar conta" : "Entrar"}
            </button>
          </p>

          {demo?.demo && demo.contas && (
            <section aria-labelledby="demo-titulo" className="mt-8 rounded-xl border border-dashed border-borda bg-papel-2 p-4">
              <h3 id="demo-titulo" className="text-[13px] font-semibold uppercase tracking-wide text-atencao">
                Demonstração com dados fictícios
              </h3>
              <p className="mt-1 text-[14px] text-suave">
                Contas e turma simuladas para avaliação{demo.ia === "mock" ? " · IA em modo determinístico (sem chave de API)" : ""}.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {demo.contas.map((c) => (
                  <Botao key={c.email} variante="contorno" type="button" onClick={() => usarConta(c)} className="text-[14px]">
                    Preencher como {c.papel === "aluno" ? "aluno fictício" : "professora fictícia"}
                  </Botao>
                ))}
              </div>
            </section>
          )}
          <p className="mt-6 text-center text-[14px]">
            <a href="/sobre" className="text-anil underline-offset-2 hover:underline">
              Conheça o projeto: o que o Degrau faz e para quem
            </a>
          </p>
        </div>
      </main>
    </div>
  );
}
