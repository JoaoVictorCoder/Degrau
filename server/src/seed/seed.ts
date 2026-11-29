// Seed repetível da demonstração (RF-39, RN-18): professora e 20 alunos
// fictícios, turma, três materiais autorizados e interações SIMULADAS
// (simulado = true), que nunca se misturam com uso real no painel.
import { fileURLToPath } from "node:url";
import type { Ctx } from "../contexto.ts";
import { hashSenha } from "../http/auth.ts";
import { criarPolitica } from "../http/rotas-identidade.ts";
import { registrarMaterial } from "../http/rotas-materiais.ts";
import { executarUmJob } from "../ingestao/worker.ts";
import { normalizarCodigo, sha256, uuid } from "../lib/util.ts";
import { paginaDoDeslocamento } from "../tutor/validador.ts";
import {
  APOSTILA_FOTOSSINTESE,
  APOSTILA_LIGACOES,
  APOSTILA_RESPIRACAO,
  ATIVIDADES_DEMO,
  CONCEITOS_FOTOSSINTESE,
  CONCEITOS_LIGACOES,
  CONCEITOS_GENETICA,
  CONCEITOS_RESPIRACAO,
  LISTA_GENETICA,
} from "./conteudo.ts";
import { gerarPdf } from "./pdf.ts";

export const CODIGO_DEMO = "BIO-7K2Q";
const LETRAS = "ABCDEFGHIJKLMNOPQRST";

/** PRNG determinístico para o seed ser reproduzível. */
function prng(semente: number) {
  let s = semente >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

export async function garantirSeed(ctx: Ctx): Promise<boolean> {
  const existe = await ctx.db.one(`SELECT 1 FROM turmas WHERE demo = true LIMIT 1`);
  if (existe) {
    await rejuvenescer(ctx);
    await garantirExtrasDemo(ctx);
    return false;
  }
  await semear(ctx);
  await garantirExtrasDemo(ctx);
  return true;
}

async function semear(ctx: Ctx) {
  const db = ctx.db;
  ctx.log.info("Criando base fictícia de demonstração…");
  const hashProf = await hashSenha("demo-professora");
  const hashAluno = await hashSenha("demo-aluno");

  const profId = uuid();
  await db.query(
    `INSERT INTO usuarios (id, nome, email_normalizado, senha_hash, papel, ficticio) VALUES ($1,$2,$3,$4,'professor',true)`,
    [profId, "Profa. Ana (fictícia)", "professora@demo.tutor", hashProf],
  );
  const alunos: { id: string; nome: string }[] = [];
  for (let i = 0; i < 20; i++) {
    const id = uuid();
    const nome = `Aluno fictício ${LETRAS[i]}`;
    alunos.push({ id, nome });
    await db.query(
      `INSERT INTO usuarios (id, nome, email_normalizado, senha_hash, papel, ficticio) VALUES ($1,$2,$3,$4,'aluno',true)`,
      [id, nome, `aluno${String(i + 1).padStart(2, "0")}@demo.tutor`, hashAluno],
    );
  }

  const turmaId = uuid();
  const topicos = { foto: uuid(), resp: uuid(), gen: uuid() };
  let politicaId = "";
  await db.tx(async (t) => {
    await t.query(
      `INSERT INTO turmas (id, nome, disciplina, professor_id, convite_codigo, convite_hash, demo)
       VALUES ($1, 'Biologia · 2º ano B', 'Biologia', $2, $3, $4, true)`,
      [turmaId, profId, CODIGO_DEMO, sha256(normalizarCodigo(CODIGO_DEMO))],
    );
    politicaId = (await criarPolitica(t, turmaId, "puro", 3, profId)).id;
    await t.query(`INSERT INTO topicos (id, turma_id, nome) VALUES ($1,$4,'Fotossíntese'), ($2,$4,'Respiração celular'), ($3,$4,'Genética')`, [
      topicos.foto,
      topicos.resp,
      topicos.gen,
      turmaId,
    ]);
    for (const a of alunos) await t.query(`INSERT INTO matriculas (turma_id, aluno_id) VALUES ($1,$2)`, [turmaId, a.id]);
  });

  // Materiais passam pelo pipeline real de ingestão (validação, chunks, vetores).
  const materiais = [
    { m: APOSTILA_FOTOSSINTESE, topico: topicos.foto, conceitos: CONCEITOS_FOTOSSINTESE },
    { m: APOSTILA_RESPIRACAO, topico: topicos.resp, conceitos: CONCEITOS_RESPIRACAO },
    { m: LISTA_GENETICA, topico: topicos.gen, conceitos: CONCEITOS_GENETICA },
  ];
  for (const x of materiais) {
    const buf = await gerarPdf(x.m.titulo, x.m.paginas);
    await registrarMaterial(ctx, { turmaId, topicoId: x.topico, titulo: x.m.titulo, buf, autorId: profId, conceitos: x.conceitos });
  }
  while (await executarUmJob(ctx)) {
    /* processa a fila */
  }

  await simularInteracoes(ctx, { turmaId, topicoId: topicos.foto, politicaId, alunos });
  ctx.log.info(`Seed concluído. Convite da turma demo: ${CODIGO_DEMO}`);
}

interface Plano {
  aluno: number;
  pergunta: string;
  conceito: string;
  estado: "aberta" | "resolvida" | "encerrada_sem_resolucao";
  nivelMax: number;
}

const RESPOSTAS: Record<string, { certa: string; errada: string }> = {
  "ciclo de Calvin": {
    certa: "O CO2 entra no ciclo e vira açúcar usando ATP e NADPH",
    errada: "Acho que é quando a planta libera oxigênio",
  },
  NADPH: { certa: "O NADPH leva elétrons para transformar o CO2 em açúcar", errada: "O NADPH é o que a planta respira à noite" },
  ATP: { certa: "O ATP dá a energia para as reações do ciclo", errada: "O ATP é o açúcar final da fotossíntese" },
  "fase clara": { certa: "Na fase clara a água é quebrada e sai oxigênio", errada: "Na fase clara o CO2 vira glicose" },
  clorofila: { certa: "A clorofila absorve a luz azul e vermelha", errada: "A clorofila absorve principalmente a luz verde" },
};

async function simularInteracoes(
  ctx: Ctx,
  a: { turmaId: string; topicoId: string; politicaId: string; alunos: { id: string }[] },
) {
  const db = ctx.db;
  const rnd = prng(2026);
  const conceitos = new Map(
    (await db.query<{ id: string; nome: string }>(`SELECT id, nome FROM conceitos WHERE turma_id = $1`, [a.turmaId])).map((c) => [
      c.nome,
      c.id,
    ]),
  );

  // Trecho da p. 12 usado nas citações simuladas (para o insight apontar a página).
  const chunk = await db.one<{ id: string; material_id: string; conteudo: string; pagina_inicio: number; ancoras: unknown }>(
    `SELECT c.id, c.material_id, c.conteudo, c.pagina_inicio, c.ancoras FROM chunks c
      WHERE c.turma_id = $1 AND c.conteudo LIKE '%ciclo de Calvin usa o ATP%' LIMIT 1`,
    [a.turmaId],
  );
  const frase = "Na fase escura, o ciclo de Calvin usa o ATP e o NADPH produzidos na fase clara para fixar o CO2 em açúcares.";
  const anc = chunk ? (typeof chunk.ancoras === "string" ? JSON.parse(chunk.ancoras) : chunk.ancoras) : [];
  const paginaCalvin = chunk ? paginaDoDeslocamento({ ancoras: anc, paginaInicio: chunk.pagina_inicio }, chunk.conteudo.indexOf(frase)) : 12;

  // 1. Sessões planejadas (perguntas frequentes + casos de apoio).
  const planos: Plano[] = [];
  const Q1 = "Por que a fase escura não precisa de luz?";
  const Q2 = "De onde vem o oxigênio liberado?";
  const Q3 = "Qual a função do ATP no ciclo de Calvin?";
  const estadoNormal = (): Plano["estado"] => (rnd() < 0.62 ? "resolvida" : rnd() < 0.7 ? "aberta" : "encerrada_sem_resolucao");
  for (let i = 3; i < 15; i++) planos.push({ aluno: i, pergunta: Q1, conceito: "ciclo de Calvin", estado: estadoNormal(), nivelMax: 1 + Math.floor(rnd() * 2) });
  for (let i = 5; i < 14; i++) planos.push({ aluno: i, pergunta: Q2, conceito: "fase clara", estado: estadoNormal(), nivelMax: Math.floor(rnd() * 3) });
  for (let i = 13; i < 19; i++) planos.push({ aluno: i, pergunta: Q3, conceito: "ATP", estado: estadoNormal(), nivelMax: 1 + Math.floor(rnd() * 2) });
  // Aluno A: 4 dúvidas encerradas sem resolução. Aluno C: 3. Aluno B: nível 3 em 5 de 6.
  const avulsas = [
    "Não entendi para que serve o NADPH",
    "O que acontece com o NADPH depois do ciclo?",
    "Por que a clorofila é verde?",
    "Qual a diferença entre fase clara e escura?",
    "Onde fica o estroma?",
    "A planta faz fotossíntese à noite?",
  ];
  for (let k = 0; k < 4; k++) planos.push({ aluno: 0, pergunta: avulsas[k]!, conceito: "NADPH", estado: "encerrada_sem_resolucao", nivelMax: 2 });
  for (let k = 0; k < 3; k++) planos.push({ aluno: 2, pergunta: avulsas[k + 2]!, conceito: "clorofila", estado: "encerrada_sem_resolucao", nivelMax: 1 });
  for (let k = 0; k < 6; k++)
    planos.push({ aluno: 1, pergunta: avulsas[k]!, conceito: k % 2 ? "NADPH" : "ciclo de Calvin", estado: k < 2 ? "resolvida" : "aberta", nivelMax: k < 5 ? 3 : 1 });
  for (let i = 15; i < 20; i++) planos.push({ aluno: i, pergunta: avulsas[i % 6]!, conceito: "clorofila", estado: "resolvida", nivelMax: 1 });

  // 2. Respostas avaliadas por conceito (falsas, verdadeiras, desconhecidas) — mapa do protótipo.
  const respostas: { conceito: string; entendeu: boolean | null }[] = [];
  const add = (c: string, f: number, v: number, d: number) => {
    for (let i = 0; i < f; i++) respostas.push({ conceito: c, entendeu: false });
    for (let i = 0; i < v; i++) respostas.push({ conceito: c, entendeu: true });
    for (let i = 0; i < d; i++) respostas.push({ conceito: c, entendeu: null });
  };
  add("ciclo de Calvin", 14, 6, 2);
  add("NADPH", 13, 12, 1);
  add("ATP", 6, 10, 0);
  add("fase clara", 4, 15, 1);
  add("clorofila", 2, 15, 0);
  // Embaralha de forma determinística e distribui entre as sessões do mesmo conceito.
  respostas.sort(() => rnd() - 0.5);
  const porConceito = new Map<string, Plano[]>();
  for (const p of planos) porConceito.set(p.conceito, [...(porConceito.get(p.conceito) ?? []), p]);
  const respostasPorPlano = new Map<Plano, typeof respostas>();
  const cursor = new Map<string, number>();
  for (const r of respostas) {
    const lista = porConceito.get(r.conceito) ?? planos;
    const i = cursor.get(r.conceito) ?? 0;
    cursor.set(r.conceito, i + 1);
    const p = lista[i % lista.length]!;
    respostasPorPlano.set(p, [...(respostasPorPlano.get(p) ?? []), r]);
  }

  // 3. Persistência em uma transação.
  const agora = Date.now();
  await db.tx(async (t) => {
    let seq = 0;
    for (let idx = 0; idx < planos.length; idx++) {
      const p = planos[idx]!;
      const alunoId = a.alunos[p.aluno]!.id;
      const sessaoId = uuid();
      const inicio = new Date(agora - (1 + (idx % 6)) * 86_400_000 + Math.floor(rnd() * 8) * 3_600_000);
      const rs = respostasPorPlano.get(p) ?? [];
      const tentativas = rs.filter((r) => r.entendeu === false).length;
      await t.query(
        `INSERT INTO sessoes (id, aluno_id, turma_id, topico_id, politica_versao_id, nivel_pista, nivel_max, tentativas_incorretas,
                              estado, pergunta_inicial, simulado, criada_em, atualizada_em, encerrada_em)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11,$11,$12)`,
        [
          sessaoId, alunoId, a.turmaId, a.topicoId, a.politicaId, Math.min(p.nivelMax, 3), p.nivelMax, tentativas, p.estado,
          p.pergunta, inicio, p.estado === "aberta" ? null : new Date(inicio.getTime() + 20 * 60_000),
        ],
      );
      let pos = 0;
      let quando = inicio.getTime();
      const turno = async (alunoTexto: string, tutorTexto: string, pergunta: string, nivel: number, analise: { conceito: string; entendeu: boolean | null; categoria: string } | null, citar: boolean) => {
        const turnoId = uuid();
        const ts = new Date((quando += 90_000));
        await t.query(
          `INSERT INTO turnos (id, sessao_id, idempotency_key, payload_hash, status, tipo_resposta, nivel_aplicado, iniciado_em, concluido_em)
           VALUES ($1,$2,$3,$4,'concluido','pedagogica',$5,$6,$6)`,
          [turnoId, sessaoId, `seed-${++seq}`, sha256(alunoTexto), nivel, ts],
        );
        const idA = uuid();
        const idT = uuid();
        await t.query(`INSERT INTO mensagens (id, sessao_id, turno_id, autor, conteudo, tipo, posicao, criada_em) VALUES ($1,$2,$3,'aluno',$4,'aluno',$5,$6)`, [
          idA, sessaoId, turnoId, alunoTexto, ++pos, ts,
        ]);
        await t.query(
          `INSERT INTO mensagens (id, sessao_id, turno_id, autor, conteudo, pergunta, nivel, tipo, posicao, criada_em)
           VALUES ($1,$2,$3,'tutor',$4,$5,$6,'pedagogica',$7,$8)`,
          [idT, sessaoId, turnoId, tutorTexto, pergunta, nivel, ++pos, ts],
        );
        if (citar && chunk) {
          await t.query(
            `INSERT INTO citacoes (id, mensagem_id, chunk_id, material_id, material_versao, pagina, trecho, ref, ordem)
             VALUES ($1,$2,$3,$4,1,$5,$6,'C1',0)`,
            [uuid(), idT, chunk.id, chunk.material_id, paginaCalvin, frase],
          );
        }
        if (analise) {
          await t.query(
            `INSERT INTO analises (id, turno_id, mensagem_id, sessao_id, turma_id, topico_id, aluno_id, conceito_id, categoria, entendeu,
                                   tipo_erro, pediu_resposta, schema_version, versao_modelo, simulado, criada_em)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,false,'avaliador-v1','seed',true,$12)`,
            [
              uuid(), turnoId, idA, sessaoId, a.turmaId, a.topicoId, alunoId, conceitos.get(analise.conceito) ?? null,
              analise.categoria, analise.entendeu, analise.entendeu === false ? "conceitual" : null, ts,
            ],
          );
        }
      };
      await turno(p.pergunta, "Vamos chegar lá juntos. Antes de qualquer pista, quero entender o seu ponto de partida.", "O que você já sabe sobre esse assunto?", 0, { conceito: p.conceito, entendeu: null, categoria: "pergunta" }, false);
      let nivel = 0;
      for (const r of rs) {
        const textos = RESPOSTAS[r.conceito]!;
        if (r.entendeu === false) nivel = Math.min(nivel + 1, 3);
        await turno(
          r.entendeu === false ? textos.errada : r.entendeu === true ? textos.certa : "Não sei bem, talvez tenha a ver com energia",
          r.entendeu === true ? "Muito bem! Isso está de acordo com o material." : "Quase: ainda tem um ponto que não confere com o material.",
          r.entendeu === true ? "Consegue explicar com suas palavras?" : "Segundo o trecho, o que acontece nessa etapa?",
          nivel,
          { conceito: r.conceito, entendeu: r.entendeu, categoria: r.entendeu === null ? "desconhecida" : "resposta" },
          r.conceito === "ciclo de Calvin" && r.entendeu === false,
        );
      }
    }
  });
}


export const CODIGO_DEMO_QUI = "QUI-3M8P";

/**
 * Complementos da demo, aplicados também a bases já semeadas (idempotente):
 * segunda turma (Química) com os mesmos alunos, para mostrar aluno em mais de
 * uma turma, e atividades publicadas. Parte das sessões simuladas passa a ser
 * a resolução de uma atividade, para o professor ver o andamento.
 */
export async function garantirExtrasDemo(ctx: Ctx): Promise<void> {
  const db = ctx.db;
  const bio = await db.one<{ id: string; professor_id: string }>(
    `SELECT id, professor_id FROM turmas WHERE demo AND convite_codigo = $1`,
    [CODIGO_DEMO],
  );
  if (!bio) return;

  let qui = await db.one<{ id: string }>(`SELECT id FROM turmas WHERE demo AND convite_codigo = $1`, [CODIGO_DEMO_QUI]);
  if (!qui) {
    const turmaId = uuid();
    const topicoId = uuid();
    await db.tx(async (t) => {
      await t.query(
        `INSERT INTO turmas (id, nome, disciplina, professor_id, convite_codigo, convite_hash, demo)
         VALUES ($1, 'Química · 2º ano B', 'Química', $2, $3, $4, true)`,
        [turmaId, bio.professor_id, CODIGO_DEMO_QUI, sha256(normalizarCodigo(CODIGO_DEMO_QUI))],
      );
      await criarPolitica(t, turmaId, "guiado", 3, bio.professor_id);
      await t.query(`INSERT INTO topicos (id, turma_id, nome) VALUES ($1,$2,'Ligações químicas')`, [topicoId, turmaId]);
      await t.query(
        `INSERT INTO matriculas (turma_id, aluno_id) SELECT $1, aluno_id FROM matriculas WHERE turma_id = $2 AND status = 'ativa'`,
        [turmaId, bio.id],
      );
    });
    const buf = await gerarPdf(APOSTILA_LIGACOES.titulo, APOSTILA_LIGACOES.paginas);
    await registrarMaterial(ctx, { turmaId, topicoId, titulo: APOSTILA_LIGACOES.titulo, buf, autorId: bio.professor_id, conceitos: CONCEITOS_LIGACOES });
    while (await executarUmJob(ctx)) {
      /* processa a fila */
    }
    qui = { id: turmaId };
    ctx.log.info(`Turma demo de Química criada. Convite: ${CODIGO_DEMO_QUI}`);
  }

  const turmas = { bio: bio.id, qui: qui.id };
  for (const a of ATIVIDADES_DEMO) {
    const turmaId = turmas[a.turma];
    const existe = await db.one(`SELECT 1 FROM atividades WHERE turma_id = $1 AND titulo = $2`, [turmaId, a.titulo]);
    if (existe) continue;
    const topico = await db.one<{ id: string }>(`SELECT id FROM topicos WHERE turma_id = $1 AND nome = $2`, [turmaId, a.topico]);
    if (!topico) continue;
    await db.query(
      `INSERT INTO atividades (id, turma_id, topico_id, titulo, enunciado, prazo, demo, criada_por)
       VALUES ($1,$2,$3,$4,$5, CASE WHEN $6::int IS NULL THEN NULL ELSE current_date + $6::int END, true, $7)`,
      [uuid(), turmaId, topico.id, a.titulo, a.enunciado, a.prazoDias, bio.professor_id],
    );
  }

  // Sessões simuladas sobre a fase escura viram a resolução da Lista 1; as do ATP, do desafio.
  const vinculos: [string, string][] = [
    [ATIVIDADES_DEMO[0]!.titulo, "Por que a fase escura não precisa de luz?"],
    [ATIVIDADES_DEMO[1]!.titulo, "Qual a função do ATP no ciclo de Calvin?"],
  ];
  for (const [titulo, pergunta] of vinculos) {
    await db.query(
      `UPDATE sessoes s SET atividade_id = a.id FROM atividades a
        WHERE a.turma_id = $1 AND a.titulo = $2 AND s.turma_id = $1 AND s.simulado AND s.atividade_id IS NULL
          AND s.pergunta_inicial = $3`,
      [bio.id, titulo, pergunta],
    );
  }
}

// Execução direta: `npm run seed -w server`.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { criarCtx } = await import("../contexto.ts");
  const ctx = await criarCtx();
  const criado = await garantirSeed(ctx);
  ctx.log.info(criado ? "Seed aplicado." : "Seed já existia; nada a fazer (execução idempotente).");
  await ctx.db.close();
}

/**
 * Numa base persistente, as interações simuladas envelhecem e saem da janela
 * "últimos 7 dias" do painel. No arranque da demo, desloca só os registros
 * simulados para que a interação mais recente fique a ~1 dia de hoje.
 * Dados reais nunca são tocados (RN-14).
 */
export async function rejuvenescer(ctx: Ctx): Promise<void> {
  const r = await ctx.db.one<{ segundos: number | null }>(
    `SELECT EXTRACT(EPOCH FROM ((now() - interval '1 day') - max(s.criada_em)))::float8 AS segundos
       FROM sessoes s JOIN turmas t ON t.id = s.turma_id WHERE t.demo AND s.simulado`,
  );
  const seg = Number(r?.segundos ?? 0);
  if (!(seg > 86_400)) return;
  const d = `${Math.floor(seg)} seconds`;
  await ctx.db.tx(async (t) => {
    const filtro = `SELECT s.id FROM sessoes s JOIN turmas tm ON tm.id = s.turma_id WHERE tm.demo AND s.simulado`;
    await t.query(`UPDATE turnos SET iniciado_em = iniciado_em + $1::interval, concluido_em = concluido_em + $1::interval WHERE sessao_id IN (${filtro})`, [d]);
    await t.query(`UPDATE mensagens SET criada_em = criada_em + $1::interval WHERE sessao_id IN (${filtro})`, [d]);
    await t.query(`UPDATE analises SET criada_em = criada_em + $1::interval WHERE simulado AND sessao_id IN (${filtro})`, [d]);
    await t.query(
      `UPDATE sessoes SET criada_em = criada_em + $1::interval, atualizada_em = atualizada_em + $1::interval,
              encerrada_em = encerrada_em + $1::interval WHERE id IN (${filtro})`,
      [d],
    );
  });
  ctx.log.info({ msg: "Dados simulados da demo reposicionados para a janela atual.", deslocamento: d });
}
