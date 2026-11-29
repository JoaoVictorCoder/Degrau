// Adaptador Gemini com fetch simulado: formato da requisição, validação da
// saída, recusa de schema, retry em 429 e falhas seguras (RNF-18, RNF-20).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ProvedorGemini, schemaJson } from "../src/ai/gemini.ts";
import { ErroProvedor } from "../src/ai/anthropic.ts";
import { AnaliseSchema } from "../src/ai/tipos.ts";

type Resp = { status: number; corpo: object };
function fetchFalso(respostas: Resp[]) {
  const chamadas: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    chamadas.push({ url, init });
    const r = respostas.shift() ?? { status: 500, corpo: {} };
    return new Response(JSON.stringify(r.corpo), { status: r.status });
  }) as unknown as typeof fetch;
  return { fn, chamadas };
}
const ok = (obj: object, extra: object = {}) => ({
  status: 200,
  corpo: {
    candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 10 },
    ...extra,
  },
});
const entrada = { topico: "Fotossíntese", perguntaInicial: null, ultimaPerguntaTutor: null, mensagem: "oi", trechos: [], conceitos: [] };
const analise = { categoria: "saudacao", entendeu: null, tipo_erro: null, pediu_resposta: false, conceito_id: null, evidencia_suficiente: true };
const novo = (fn: typeof fetch) => new ProvedorGemini({ chave: "k", modelo: "g-gerador", modeloAvaliador: "g-avaliador", fetchFn: fn });

test("Gemini: requisição usa o modelo avaliador, a chave no cabeçalho e o JSON Schema", async () => {
  const f = fetchFalso([ok(analise)]);
  const r = await novo(f.fn).avaliar(entrada);
  assert.deepEqual(r.analise, analise);
  assert.equal(r.uso.entrada, 120);
  assert.equal(r.uso.saida, 40, "conta também os tokens de raciocínio");
  assert.match(f.chamadas[0]!.url, /models\/g-avaliador:generateContent$/);
  assert.equal((f.chamadas[0]!.init.headers as Record<string, string>)["x-goog-api-key"], "k");
  const corpo = JSON.parse(String(f.chamadas[0]!.init.body));
  assert.equal(corpo.generationConfig.responseMimeType, "application/json");
  assert.ok(corpo.generationConfig.responseJsonSchema.properties.entendeu);
  assert.ok(!("$schema" in schemaJson(AnaliseSchema)));
});

test("Gemini: JSON inválido, campo extra, bloqueio ou corte viram análise desconhecida (RN-12)", async () => {
  const casos: Resp[] = [
    { status: 200, corpo: { candidates: [{ content: { parts: [{ text: "não é json" }] }, finishReason: "STOP" }] } },
    ok({ ...analise, extra: 1 }),
    ok(analise, { promptFeedback: { blockReason: "SAFETY" } }),
    { status: 200, corpo: { candidates: [{ content: { parts: [{ text: "{" }] }, finishReason: "MAX_TOKENS" }] } },
  ];
  for (const c of casos) {
    const r = await novo(fetchFalso([c]).fn).avaliar(entrada);
    assert.equal(r.analise, null);
  }
});

test("Gemini: se a API recusar o schema, repete pedindo só JSON e passa a validar pelo zod", async () => {
  const f = fetchFalso([{ status: 400, corpo: { error: { message: "Invalid JSON schema" } } }, ok(analise), ok(analise)]);
  const p = novo(f.fn);
  assert.deepEqual((await p.avaliar(entrada)).analise, analise);
  await p.avaliar(entrada);
  const corpos = f.chamadas.map((c) => JSON.parse(String(c.init.body)).generationConfig);
  assert.ok(corpos[0].responseJsonSchema);
  assert.ok(!corpos[1].responseJsonSchema && !corpos[2].responseJsonSchema);
});

test("Gemini: 429 tem retry com backoff; chave inválida é erro definitivo", async () => {
  const f = fetchFalso([{ status: 429, corpo: {} }, ok(analise)]);
  assert.deepEqual((await novo(f.fn).avaliar(entrada)).analise, analise);
  assert.equal(f.chamadas.length, 2);
  await assert.rejects(novo(fetchFalso([{ status: 403, corpo: {} }]).fn).avaliar(entrada), (e: unknown) => {
    return e instanceof ErroProvedor && !e.transitorio;
  });
  await assert.rejects(novo(fetchFalso([{ status: 503, corpo: {} }, { status: 503, corpo: {} }, { status: 503, corpo: {} }]).fn).avaliar(entrada), (e: unknown) => {
    return e instanceof ErroProvedor && e.transitorio;
  });
});

test("Gemini: cota diária esgotada não repete; o gerador passa para o modelo do avaliador", async () => {
  const cota = { status: 429, corpo: { error: { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "53972s" }] } } };
  const cand = { texto: "Veja o trecho [C1].", citacoes: [], pergunta_final: "O que ele diz?" };
  const f = fetchFalso([cota, ok(cand)]);
  const r = await novo(f.fn).gerar({ ...entrada, nivel: 1, modo: "guiado", perguntaInicial: "x", historico: [], analise, situacao: "" } as never);
  assert.deepEqual(r.candidata, cand);
  assert.equal(f.chamadas.length, 2, "sem backoff inútil no 429 de cota");
  assert.match(f.chamadas[0]!.url, /g-gerador/);
  assert.match(f.chamadas[1]!.url, /g-avaliador/);
  assert.equal(r.uso.modelo, "g-avaliador");
});

test("Gemini: auditoria de vazamento inválida reprova a candidata (falha segura)", async () => {
  const r = await novo(fetchFalso([{ status: 200, corpo: { candidates: [] } }]).fn).verificarVazamento({
    perguntaInicial: "x",
    nivel: 2,
    texto: "y",
    trechos: [],
  });
  assert.equal(r.vaza, true);
});

test("Reserva: falha do provedor principal vai para o adapter determinístico e pausa o principal", async () => {
  const { ProvedorComReserva } = await import("../src/ai/reserva.ts");
  const { ProvedorMock } = await import("../src/ai/mock.ts");
  let t = 0;
  let chamadasPrincipal = 0;
  const cota = { status: 429, corpo: { error: { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "9000s" }] } } };
  const principal = novo(((async () => {
    chamadasPrincipal++;
    return new Response(JSON.stringify(cota.corpo), { status: 429 });
  }) as unknown) as typeof fetch);
  const p = new ProvedorComReserva({ principal, reserva: new ProvedorMock(), log: () => {}, agora: () => t });
  const r = await p.avaliar(entrada);
  assert.ok(r.analise, "a reserva respondeu");
  assert.equal(r.uso.modelo, "mock-v1");
  assert.equal(p.nome, "gemini");
  await p.avaliar(entrada);
  assert.equal(chamadasPrincipal, 1, "em pausa: a segunda chamada nem tenta o principal");
  t = 31 * 60_000;
  await p.avaliar(entrada);
  assert.equal(chamadasPrincipal, 2, "após a pausa volta a tentar o principal");
});
