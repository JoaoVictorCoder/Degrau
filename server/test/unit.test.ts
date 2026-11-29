// Testes unitários das regras puras (CT-08, CT-12, CT-13, CT-14, CT-16).
import { test } from "node:test";
import assert from "node:assert/strict";
import { concluir, decidirNivel, ehTentativaValida, type SituacaoSessao } from "../src/tutor/politica.ts";
import { limparTexto, paginaDoDeslocamento, semPerguntaNoFim, validarCandidata } from "../src/tutor/validador.ts";
import { segmentar } from "../src/ingestao/chunker.ts";
import type { Analise, Trecho } from "../src/ai/tipos.ts";
import { anonimizar, gerarCodigoConvite, normalizarTexto } from "../src/lib/util.ts";

const inicio: SituacaoSessao = { nivel: 0, nivelMax: 0, tentativas: 0, estado: "aberta" };
const errada: Analise = {
  categoria: "resposta",
  entendeu: false,
  tipo_erro: "conceitual",
  pediu_resposta: false,
  conceito_id: null,
  evidencia_suficiente: true,
};

test("CT-12: tentativa incorreta válida sobe no máximo um nível até 3", () => {
  let s = inicio;
  for (const esperado of [1, 2, 3, 3, 3]) {
    const d = decidirNivel(s, { modo: "puro", n: 3 }, errada, { primeiraMensagem: false });
    assert.equal(d.nivel, esperado);
    assert.equal(d.contouTentativa, true);
    s = d;
  }
  assert.equal(s.tentativas, 5);
});

test("CT-14: modo puro nunca alcança o nível 4", () => {
  let s = inicio;
  for (let i = 0; i < 20; i++) s = decidirNivel(s, { modo: "puro", n: 1 }, errada, { primeiraMensagem: false });
  assert.equal(s.nivel, 3);
});

test("CT-14: guiado com N=3 — duas tentativas não liberam, a terceira libera o nível 4", () => {
  const pol = { modo: "guiado" as const, n: 3 };
  const d1 = decidirNivel(inicio, pol, errada, { primeiraMensagem: false });
  const d2 = decidirNivel(d1, pol, errada, { primeiraMensagem: false });
  assert.equal(d2.nivel, 2);
  const d3 = decidirNivel(d2, pol, errada, { primeiraMensagem: false });
  assert.equal(d3.nivel, 4);
});

test("CT-14: guiado com N=1 e N=10 respeita o limiar exato", () => {
  assert.equal(decidirNivel(inicio, { modo: "guiado", n: 1 }, errada, { primeiraMensagem: false }).nivel, 4);
  let s = inicio;
  for (let i = 1; i <= 10; i++) {
    s = decidirNivel(s, { modo: "guiado", n: 10 }, errada, { primeiraMensagem: false });
    assert.equal(s.nivel, i < 10 ? Math.min(i, 3) : 4, `tentativa ${i}`);
  }
});

test("CT-13 / RN-08: pedido de resposta, desconhecido, pergunta inicial e outras categorias não contam", () => {
  const pol = { modo: "guiado" as const, n: 1 };
  const casos: [Analise | null, boolean][] = [
    [{ ...errada, categoria: "pedido_resposta", pediu_resposta: true }, false],
    [{ ...errada, entendeu: null }, false],
    [null, false],
    [{ ...errada, categoria: "saudacao" }, false],
    [{ ...errada, categoria: "fora_topico" }, false],
    [errada, true],
  ];
  for (const [a] of casos) {
    const d = decidirNivel(inicio, pol, a, { primeiraMensagem: true });
    assert.equal(d.nivel, 0, "a primeira mensagem nunca conta");
    assert.equal(d.tentativas, 0);
  }
  for (const [a, conta] of casos) {
    const d = decidirNivel(inicio, pol, a, { primeiraMensagem: false });
    assert.equal(d.contouTentativa, conta, JSON.stringify(a));
    assert.equal(ehTentativaValida(a, false), conta);
    if (!conta) assert.equal(d.nivel, 0);
  }
});

test("RN-11 / CT-16: entendeu=true só aguarda confirmação; resolução exige confirmação explícita", () => {
  const d = decidirNivel(inicio, { modo: "puro", n: 3 }, { ...errada, entendeu: true, tipo_erro: null }, { primeiraMensagem: false });
  assert.equal(d.estado, "aguardando_confirmacao");
  assert.deepEqual(concluir("aberta", "confirmar_resolucao"), {
    erro: "Só é possível confirmar a resolução depois que o tutor reconhecer sua compreensão.",
  });
  assert.deepEqual(concluir("aguardando_confirmacao", "confirmar_resolucao"), { estado: "resolvida" });
  assert.deepEqual(concluir("aberta", "encerrar"), { estado: "encerrada_sem_resolucao" });
  assert.ok("erro" in concluir("resolvida", "encerrar"));
});

const trecho: Trecho = {
  ref: "C1",
  chunkId: "c1",
  materialId: "m1",
  materialVersao: 1,
  titulo: "Apostila",
  paginaInicio: 11,
  paginaFim: 12,
  ancoras: [
    { pagina: 11, inicio: 0 },
    { pagina: 12, inicio: 60 },
  ],
  conteudo:
    "Ciclo de Calvin tem três etapas: fixação, redução e regeneração. Na fase escura, o ciclo de Calvin usa o ATP e o NADPH produzidos na fase clara para fixar o CO2 em açúcares.",
  score: 0.5,
};

test("RN-05: página física vem das âncoras do chunk", () => {
  assert.equal(paginaDoDeslocamento(trecho, 5), 11);
  assert.equal(paginaDoDeslocamento(trecho, 80), 12);
});

test("RF-29 / RI-03: candidata válida passa e cita a página correta", () => {
  const r = validarCandidata(
    {
      texto: "Quase: dê uma olhada neste trecho: “o ciclo de Calvin usa o ATP e o NADPH” [C1]",
      citacoes: [{ ref: "C1", trecho: "o ciclo de Calvin usa o ATP e o NADPH produzidos na fase clara" }],
      pergunta_final: "Segundo o trecho, qual gás entra nessa fase?",
    },
    [trecho],
    2,
  );
  assert.deepEqual(r.motivos, []);
  assert.equal(r.citacoes[0]!.pagina, 12);
});

test("RF-29 / RI-03: referência inventada, trecho não literal, página fora e falta de pergunta são bloqueados", () => {
  const casos = [
    { texto: "Veja [C9].", citacoes: [{ ref: "C9", trecho: "qualquer coisa inventada aqui" }], pergunta_final: "Ok?" },
    { texto: "Veja [C1].", citacoes: [{ ref: "C1", trecho: "o ciclo de Krebs produz glicose no estroma" }], pergunta_final: "Ok?" },
    {
      texto: "Veja a página 30 [C1].",
      citacoes: [{ ref: "C1", trecho: "o ciclo de Calvin usa o ATP e o NADPH" }],
      pergunta_final: "Ok?",
    },
    { texto: "Veja [C1].", citacoes: [{ ref: "C1", trecho: "o ciclo de Calvin usa o ATP e o NADPH" }], pergunta_final: "Pense nisso." },
    { texto: "Pense no ciclo.", citacoes: [], pergunta_final: "O que entra?" },
    {
      texto: "Leia <script>alert(1)</script> [C1]",
      citacoes: [{ ref: "C1", trecho: "o ciclo de Calvin usa o ATP e o NADPH" }],
      pergunta_final: "Ok?",
    },
  ];
  for (const c of casos) assert.equal(validarCandidata(c, [trecho], 2).ok, false, c.texto);
});

test("CT-08: chunker preserva páginas e âncoras com frase na quebra de página", () => {
  const frase = (n: number) => `Esta é a frase número ${n} do material de teste sobre fotossíntese e cloroplastos.`;
  const paginas = [1, 2, 3].map((p) => ({ pagina: p, texto: Array.from({ length: 40 }, (_, i) => frase(p * 100 + i)).join(" ") }));
  const chunks = segmentar(paginas, { alvoMin: 500, alvoMax: 800, sobreposicao: 100 });
  assert.ok(chunks.length >= 2);
  for (const c of chunks) {
    assert.ok(c.tokens <= 800 + 30, `chunk com ${c.tokens} tokens`);
    assert.ok(c.paginaInicio >= 1 && c.paginaFim <= 3 && c.paginaInicio <= c.paginaFim);
    // cada frase "N" deve estar na página floor(N/100)
    for (const a of c.ancoras) {
      const m = c.conteudo.slice(a.inicio).match(/número (\d+)/);
      assert.equal(Math.floor(Number(m![1]) / 100), a.pagina);
    }
  }
  // sobreposição: o fim de um chunk reaparece no início do próximo
  const ultimaFrase = chunks[0]!.conteudo.split(". ").at(-1)!;
  assert.ok(chunks[1]!.conteudo.includes(ultimaFrase.slice(0, 30)));
});

test("RN-03: convite tem prefixo e ≥80 bits; normalização e anonimização", () => {
  const c = gerarCodigoConvite("Biologia");
  assert.match(c, /^BIO-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{5}$/);
  assert.ok(17 * Math.log2(31) >= 80);
  assert.equal(normalizarTexto("  Por que a Fase ESCURA não precisa de luz?? "), "por que a fase escura nao precisa de luz");
  assert.equal(anonimizar("meu email é ana@escola.br"), "meu email é [e-mail]");
});

test("Pergunta repetida no fim do texto é removida (a pergunta final é exibida à parte)", () => {
  assert.equal(
    semPerguntaNoFim("A fase escura fixa carbono [C2]. Para começar, o que você já sabe sobre essa etapa?"),
    "A fase escura fixa carbono [C2].",
  );
  assert.equal(semPerguntaNoFim("Veja o trecho [C1]. Ele cita o estroma [C2]?"), "Veja o trecho [C1].");
  assert.equal(limparTexto("Ocorre no estroma [C2, C4]. Você sabe onde fica?"), "Ocorre no estroma [C2][C4].");
  assert.equal(semPerguntaNoFim("O que você já sabe?"), "O que você já sabe?");
  assert.equal(semPerguntaNoFim("Muito bem! Você percebeu a ideia [C1]."), "Muito bem! Você percebeu a ideia [C1].");
});
