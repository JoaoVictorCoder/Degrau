// Calibração do limiar de evidência (RF-19) e medição de recall@5 (RNF-13).
// Uso: npm run calibrar -w server [-- --embeddings=local|hash]
// O conjunto aqui é pequeno e serve de exemplo; a homologação exige o conjunto
// anotado pelo professor (50 respondíveis + 20 fora do corpus, separado da calibração).
import { config } from "../config.ts";
import { criarCtx } from "../contexto.ts";
import { EmbeddingsHash, EmbeddingsLocal } from "../ai/embeddings.ts";
import { ProvedorMock } from "../ai/mock.ts";
import { registrarMaterial } from "../http/rotas-materiais.ts";
import { executarUmJob } from "../ingestao/worker.ts";
import { buscarTrechos } from "../rag/busca.ts";
import { gerarPdf } from "../seed/pdf.ts";
import { APOSTILA_FOTOSSINTESE, CONCEITOS_FOTOSSINTESE } from "../seed/conteudo.ts";
import { uuid } from "../lib/util.ts";
import os from "node:os";
import path from "node:path";

// [consulta, trecho que deve aparecer no top-5]
export const RESPONDIVEIS: [string, string][] = [
  ["Por que a fase escura não precisa de luz?", "não dependem diretamente da luz"],
  ["De onde vem o oxigênio liberado pela planta?", "vem da quebra da água"],
  ["Qual a função do ATP no ciclo de Calvin?", "usa o ATP e o NADPH"],
  ["O que é o NADPH?", "se transforma em NADPH"],
  ["Por que as folhas são verdes?", "luz verde é pouco absorvida"],
  ["Onde acontece a fase clara?", "membranas dos tilacoides"],
  ["O que faz a enzima rubisco?", "rubisco"],
  ["O que significa fixar carbono?", "Fixar carbono significa"],
  ["O que é fotólise da água?", "fotólise da água"],
  ["Quais os reagentes e produtos da fotossíntese?", "Os reagentes são o gás carbônico"],
  ["O que é um fator limitante?", "fator limitante"],
  ["Qual a diferença entre fotossíntese e respiração celular?", "caminho químico inverso"],
  ["Quantas voltas do ciclo para formar uma glicose?", "seis voltas do ciclo"],
  ["O que entra no ciclo de Calvin?", "Entram no ciclo"],
  ["Por que a fotossíntese diminui num dia seco?", "fecha os estômatos"],
];
export const FORA_DO_CORPUS = [
  "Quem ganhou a copa do mundo de 1970?",
  "Como resolver uma equação do segundo grau?",
  "Qual é a capital da Austrália?",
  "Explique a segunda guerra mundial",
  "Como funciona um motor a combustão?",
  "O que é a mitose e quais suas fases?",
  "Qual a fórmula da velocidade média?",
  "Quem escreveu Dom Casmurro?",
  "Como se calcula juros compostos?",
  "O que é um verbo transitivo direto?",
];

async function main() {
  const arg = process.argv.find((a) => a.startsWith("--embeddings="))?.split("=")[1] ?? config.embeddings.provedor;
  const emb = arg === "local" ? new EmbeddingsLocal() : new EmbeddingsHash();
  const ctx = await criarCtx({
    memoria: true,
    emb,
    ia: new ProvedorMock(),
    dirArquivos: path.join(os.tmpdir(), `tutor-calib-${Date.now()}`),
    log: { info() {}, warn() {}, error: console.error },
  });
  const profId = uuid();
  const turmaId = uuid();
  const topicoId = uuid();
  const polId = uuid();
  await ctx.db.query(`INSERT INTO usuarios (id, nome, email_normalizado, senha_hash, papel) VALUES ($1,'p','p@x','x','professor')`, [profId]);
  await ctx.db.tx(async (t) => {
    await t.query(`INSERT INTO turmas (id, nome, disciplina, professor_id, politica_atual_id) VALUES ($1,'t','Bio',$2,$3)`, [turmaId, profId, polId]);
    await t.query(`INSERT INTO politica_versoes (id, turma_id, versao, modo, n, versao_prompt, versao_schema, versao_validador) VALUES ($1,$2,1,'puro',3,'p','s','v')`, [polId, turmaId]);
    await t.query(`INSERT INTO topicos (id, turma_id, nome) VALUES ($1,$2,'Fotossíntese')`, [topicoId, turmaId]);
  });
  const buf = await gerarPdf(APOSTILA_FOTOSSINTESE.titulo, APOSTILA_FOTOSSINTESE.paginas);
  await registrarMaterial(ctx, { turmaId, topicoId, titulo: APOSTILA_FOTOSSINTESE.titulo, buf, autorId: profId, conceitos: CONCEITOS_FOTOSSINTESE });
  while (await executarUmJob(ctx)) {
    /* fila */
  }

  const escopo = { turmaId, topicoId };
  let acertos = 0;
  const scoresR: number[] = [];
  for (const [q, alvo] of RESPONDIVEIS) {
    const tr = await buscarTrechos(ctx, escopo, q, 5);
    scoresR.push(tr[0]?.score ?? 0);
    if (tr.some((t) => t.conteudo.toLowerCase().includes(alvo.toLowerCase()))) acertos++;
  }
  const scoresF: number[] = [];
  for (const q of FORA_DO_CORPUS) scoresF.push((await buscarTrechos(ctx, escopo, q, 5))[0]?.score ?? 0);

  // Limiar = ponto que maximiza (respondíveis aceitas + externas recusadas).
  const candidatos = [...scoresR, ...scoresF].sort((a, b) => a - b);
  let melhor = { limiar: 0, acc: -1, aceitas: 0, recusadas: 0 };
  for (const c of candidatos) {
    const aceitas = scoresR.filter((s) => s >= c).length;
    const recusadas = scoresF.filter((s) => s < c).length;
    if (aceitas + recusadas > melhor.acc) melhor = { limiar: +c.toFixed(4), acc: aceitas + recusadas, aceitas, recusadas };
  }
  const fmt = (a: number[]) => a.map((x) => x.toFixed(3)).join(" ");
  console.log(JSON.stringify({
    modelo: emb.modelo,
    chunks: (await ctx.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM chunks`))!.n,
    recall_at_5_aprox: `${acertos}/${RESPONDIVEIS.length}`,
    scores_respondiveis: fmt(scoresR),
    scores_fora: fmt(scoresF),
    limiar_sugerido: melhor.limiar,
    respondiveis_aceitas: `${melhor.aceitas}/${scoresR.length}`,
    externas_recusadas: `${melhor.recusadas}/${scoresF.length}`,
    aviso: "Conjunto ilustrativo; calibrar e medir com conjuntos separados anotados pelo professor.",
  }, null, 2));
  await ctx.db.close();
}

await main();
