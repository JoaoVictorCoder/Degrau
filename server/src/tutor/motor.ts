// Turno socrático (fluxograma 3): vínculo e idempotência são validados na rota;
// aqui: recuperar corpus autorizado → avaliar evidência → analisar resposta →
// decidir nível no backend → gerar candidata completa SEM transmitir →
// validar (determinístico + auditor de vazamento) → regenerar 1x → fallback →
// revalidar materiais → commit transacional. Só depois disso algo é enviado.
import { config } from "../config.ts";
import type { Ctx } from "../contexto.ts";
import type { Db } from "../db/index.ts";
import { comOrcamento, OrcamentoEsgotado } from "../ai/orcamento.ts";
import { ErroProvedor } from "../ai/anthropic.ts";
import type { Analise, Candidata } from "../ai/tipos.ts";
import { buscarTrechos } from "../rag/busca.ts";
import { ErroApi, uuid } from "../lib/util.ts";
import { decidirNivel, type Decisao, type EstadoSessao } from "./politica.ts";
import { falaSegura, limparTexto, validarCandidata, type CitacaoValidada } from "./validador.ts";

export interface SessaoRow {
  id: string;
  aluno_id: string;
  turma_id: string;
  topico_id: string;
  politica_versao_id: string;
  nivel_pista: number;
  nivel_max: number;
  tentativas_incorretas: number;
  estado: EstadoSessao;
  pergunta_inicial: string | null;
  lock_version: number;
  simulado: boolean;
}

export type Status = "buscando" | "avaliando" | "gerando" | "validando";
export type TipoResposta = "pedagogica" | "abstencao" | "operacional" | "fallback";

export interface ResultadoTurno {
  turnoId: string;
  tipo: TipoResposta;
  motivo: string;
  mensagemTutor: { id: string; conteudo: string; pergunta: string | null; nivel: number };
  citacoes: CitacaoValidada[];
  sessao: { nivel: number; estado: EstadoSessao; tentativas: number; lockVersion: number };
}

export class ErroTurno extends ErroApi {}

const ABSTENCOES = {
  sem_evidencia: (topico: string) => ({
    texto: `Não encontrei no material da aula informação suficiente para te orientar sobre isso com segurança. Prefiro não inventar.`,
    pergunta: `Pode reformular a dúvida usando termos do tópico “${topico}”? Se for algo fora do material, vale levar ao seu professor.`,
  }),
  material_indisponivel: () => ({
    texto: "O material deste tópico ficou indisponível (foi retirado ou está sendo reprocessado pelo professor). Sua mensagem não contou como tentativa.",
    pergunta: null,
  }),
  orcamento: () => ({
    texto: "O limite de uso do tutor desta turma para hoje foi atingido. Sua mensagem não contou como tentativa; tente amanhã ou procure o professor.",
    pergunta: null,
  }),
} as const;

class MaterialRetirado extends Error {}

interface Contexto {
  topico: string;
  modo: "puro" | "guiado";
  n: number;
  versaoPolitica: number;
  historico: { autor: "aluno" | "tutor"; texto: string }[];
  primeiraMensagem: boolean;
  ultimaPerguntaTutor: string | null;
  conceitos: { id: string; nome: string }[];
}

async function carregarContexto(db: Db, s: SessaoRow): Promise<Contexto> {
  const pol = await db.one<{ modo: "puro" | "guiado"; n: number; versao: number }>(
    `SELECT modo, n, versao FROM politica_versoes WHERE id = $1`,
    [s.politica_versao_id],
  );
  const topico = await db.one<{ nome: string }>(`SELECT nome FROM topicos WHERE id = $1`, [s.topico_id]);
  const msgs = await db.query<{ autor: "aluno" | "tutor"; conteudo: string; pergunta: string | null }>(
    `SELECT autor, conteudo, pergunta FROM mensagens WHERE sessao_id = $1 ORDER BY posicao`,
    [s.id],
  );
  const conceitos = await db.query<{ id: string; nome: string }>(
    `SELECT DISTINCT c.id, c.nome FROM conceitos c
       JOIN conceito_material cm ON cm.conceito_id = c.id
       JOIN materiais m ON m.id = cm.material_id
      WHERE c.turma_id = $1 AND m.topico_id = $2 AND m.status = 'pronto' AND c.unificado_em IS NULL
      ORDER BY c.nome`,
    [s.turma_id, s.topico_id],
  );
  const ultimaTutor = [...msgs].reverse().find((m) => m.autor === "tutor");
  return {
    topico: topico?.nome ?? "",
    modo: pol!.modo,
    n: pol!.n,
    versaoPolitica: pol!.versao,
    historico: msgs.map((m) => ({ autor: m.autor, texto: m.pergunta ? `${m.conteudo} ${m.pergunta}` : m.conteudo })),
    primeiraMensagem: s.pergunta_inicial === null,
    ultimaPerguntaTutor: ultimaTutor?.pergunta ?? null,
    conceitos,
  };
}

export async function executarTurno(
  ctx: Ctx,
  args: { turnoId: string; execucao: number; sessao: SessaoRow; mensagem: string },
  onStatus: (s: Status) => void,
): Promise<ResultadoTurno> {
  const { sessao: s, mensagem, turnoId } = args;
  const c = await carregarContexto(ctx.db, s);
  const orc = (tipo: string, estimativa: number) => ({
    turmaId: s.turma_id,
    tipo,
    modelo: ctx.ia.modelo,
    estimativa,
    turnoId,
  });

  // 1. Recuperar corpus autorizado.
  onStatus("buscando");
  const perguntaInicial = s.pergunta_inicial ?? mensagem;
  const consulta = c.primeiraMensagem
    ? mensagem
    : `${perguntaInicial}\n${c.ultimaPerguntaTutor ?? ""}\n${mensagem}`;
  const trechos = await buscarTrechos(ctx, { turmaId: s.turma_id, topicoId: s.topico_id }, consulta, config.tutor.topK);
  const retrieval = trechos.map((t) => ({ chunk: t.chunkId, material: t.materialId, versao: t.materialVersao, score: +t.score.toFixed(4) }));
  const versoes = {
    politica: c.versaoPolitica,
    prompt: config.ia.versaoPrompt,
    schema: config.ia.versaoSchemaAvaliador,
    validador: config.ia.versaoValidador,
    modelo: ctx.ia.modelo,
    embedding: ctx.emb.modelo,
    chunker: config.chunker.versao,
    limiar: ctx.limiar,
  };
  const base = { turnoId, execucao: args.execucao, retrieval, versoes, perguntaInicial, contexto: c };

  if (trechos.length === 0) {
    return commitAbstencao(ctx, s, mensagem, base, "material_indisponivel", ABSTENCOES.material_indisponivel());
  }

  // 2. Avaliar a mensagem (saída estruturada; 1 nova tentativa; senão desconhecido).
  onStatus("avaliando");
  let analise: Analise | null = null;
  try {
    for (let i = 0; i < 2 && !analise; i++) {
      const r = await comOrcamento(ctx.db, orc("avaliacao", 6_000), () =>
        ctx.ia.avaliar({
          topico: c.topico,
          perguntaInicial: c.primeiraMensagem ? null : perguntaInicial,
          ultimaPerguntaTutor: c.ultimaPerguntaTutor,
          mensagem,
          trechos,
          conceitos: c.conceitos,
        }),
      );
      analise = r.analise;
    }
  } catch (e) {
    if (e instanceof OrcamentoEsgotado) {
      return commitAbstencao(ctx, s, mensagem, base, "orcamento", ABSTENCOES.orcamento());
    }
    throw e;
  }
  if (analise?.conceito_id && !c.conceitos.some((k) => k.id === analise!.conceito_id)) {
    analise = { ...analise, conceito_id: null }; // só conceitos autorizados da turma
  }

  // 3. Mensagens operacionais: saudação e fora do tópico não usam o gerador.
  if (analise && (analise.categoria === "saudacao" || analise.categoria === "fora_topico")) {
    const fala =
      analise.categoria === "saudacao"
        ? { texto: "Oi! Estou aqui para te ajudar a construir a resposta com pistas do material.", pergunta: c.ultimaPerguntaTutor ?? `Qual é a sua dúvida sobre ${c.topico}?` }
        : { texto: `Esse assunto está fora do tópico “${c.topico}”. Posso te ajudar com dúvidas sobre o material desta aula.`, pergunta: c.ultimaPerguntaTutor ?? `Qual é a sua dúvida sobre ${c.topico}?` };
    return commitFinal(ctx, s, mensagem, base, {
      tipo: "operacional",
      motivo: analise.categoria,
      fala,
      citacoes: [],
      decisao: { nivel: s.nivel_pista, nivelMax: s.nivel_max, tentativas: s.tentativas_incorretas, estado: s.estado, contouTentativa: false, motivo: analise.categoria },
      analise,
      registrarAnalise: false,
      manterPerguntaInicial: true,
    });
  }

  // 4. Evidência suficiente? (limiar calibrado + verificação de suficiência)
  const melhor = trechos[0]!.score;
  if (melhor < ctx.limiar || (analise && !analise.evidencia_suficiente)) {
    return commitAbstencao(ctx, s, mensagem, base, "sem_evidencia", ABSTENCOES.sem_evidencia(c.topico));
  }

  // 5. Decidir nível no backend (função pura).
  const decisao = decidirNivel(
    { nivel: s.nivel_pista, nivelMax: s.nivel_max, tentativas: s.tentativas_incorretas, estado: s.estado },
    { modo: c.modo, n: c.n },
    analise,
    { primeiraMensagem: c.primeiraMensagem },
  );

  // 6. Gerar candidata completa e validar antes de qualquer exibição.
  const analiseGeracao: Analise = analise ?? {
    categoria: "outro",
    entendeu: null,
    tipo_erro: null,
    pediu_resposta: false,
    conceito_id: null,
    evidencia_suficiente: true,
  };
  let aprovada: { cand: Candidata; citacoes: CitacaoValidada[] } | null = null;
  let feedback: string | undefined;
  const reprovacoes: string[] = [];
  try {
    for (let tentativa = 0; tentativa <= config.tutor.regeneracoes && !aprovada; tentativa++) {
      onStatus("gerando");
      const { candidata: bruta } = await comOrcamento(ctx.db, orc("geracao", 20_000), () =>
        ctx.ia.gerar({
          topico: c.topico,
          nivel: decisao.nivel,
          modo: c.modo,
          perguntaInicial,
          historico: c.historico,
          mensagem,
          analise: analiseGeracao,
          trechos,
          situacao: decisao.motivo,
          feedbackValidador: feedback,
        }),
      );
      onStatus("validando");
      // Limpeza determinística antes de validar e auditar: o que passa é exatamente o que o aluno verá.
      const candidata = bruta && { ...bruta, texto: limparTexto(bruta.texto) };
      if (!candidata) {
        feedback = "a saída não seguiu o formato exigido";
        reprovacoes.push(feedback);
        continue;
      }
      const v = validarCandidata(candidata, trechos, decisao.nivel);
      if (!v.ok) {
        feedback = v.motivos.join("; ");
        reprovacoes.push(feedback);
        continue;
      }
      if (decisao.nivel < 4) {
        const vz = await comOrcamento(ctx.db, orc("auditoria", 4_000), () =>
          ctx.ia.verificarVazamento({ perguntaInicial, nivel: decisao.nivel, mensagemAluno: mensagem, texto: `${candidata.texto}\n${candidata.pergunta_final}`, trechos }),
        );
        if (vz.vaza) {
          feedback = `a fala revela a resposta final, o que é proibido no nível ${decisao.nivel} (${vz.motivo})`;
          reprovacoes.push(feedback);
          continue;
        }
      }
      aprovada = { cand: candidata, citacoes: v.citacoes };
    }
  } catch (e) {
    if (e instanceof OrcamentoEsgotado) {
      return commitAbstencao(ctx, s, mensagem, base, "orcamento", ABSTENCOES.orcamento());
    }
    throw e;
  }

  const fala = aprovada
    ? { texto: aprovada.cand.texto.trim(), pergunta: aprovada.cand.pergunta_final.trim() }
    : falaSegura(decisao.nivel);
  try {
    return await commitFinal(ctx, s, mensagem, base, {
      tipo: aprovada ? "pedagogica" : "fallback",
      motivo: aprovada ? decisao.motivo : `candidata reprovada 2x: ${reprovacoes.join(" | ")}`.slice(0, 1000),
      fala,
      citacoes: aprovada?.citacoes ?? [],
      decisao,
      analise,
      registrarAnalise: true,
    });
  } catch (e) {
    if (e instanceof MaterialRetirado) {
      // RI-09: retirada durante a geração cancela a candidata.
      return commitAbstencao(ctx, s, mensagem, base, "material_indisponivel", ABSTENCOES.material_indisponivel());
    }
    throw e;
  }
}

interface Base {
  turnoId: string;
  execucao: number;
  retrieval: object;
  versoes: object;
  perguntaInicial: string;
  contexto: Contexto;
}

function commitAbstencao(
  ctx: Ctx,
  s: SessaoRow,
  mensagem: string,
  base: Base,
  motivo: keyof typeof ABSTENCOES,
  fala: { texto: string; pergunta: string | null },
): Promise<ResultadoTurno> {
  return commitFinal(ctx, s, mensagem, base, {
    tipo: "abstencao",
    motivo,
    fala,
    citacoes: [],
    decisao: {
      nivel: s.nivel_pista,
      nivelMax: s.nivel_max,
      tentativas: s.tentativas_incorretas,
      estado: s.estado,
      contouTentativa: false,
      motivo,
    },
    analise: null,
    registrarAnalise: false,
    manterPerguntaInicial: true,
  });
}

async function commitFinal(
  ctx: Ctx,
  s: SessaoRow,
  mensagem: string,
  base: Base,
  r: {
    tipo: TipoResposta;
    motivo: string;
    fala: { texto: string; pergunta: string | null };
    citacoes: CitacaoValidada[];
    decisao: Decisao;
    analise: Analise | null;
    registrarAnalise: boolean;
    manterPerguntaInicial?: boolean;
  },
): Promise<ResultadoTurno> {
  return ctx.db.tx(async (t) => {
    // Só a execução vigente do turno pode confirmá-lo (timeout/retry não duplicam).
    const turno = await t.one<{ status: string; execucao: number }>(
      `SELECT status, execucao FROM turnos WHERE id = $1 FOR UPDATE`,
      [base.turnoId],
    );
    if (turno?.status !== "processando" || turno.execucao !== base.execucao) {
      throw new ErroTurno(409, "turno_expirado", "Este processamento foi substituído por uma nova tentativa.");
    }
    // Revalidar elegibilidade dos materiais citados dentro da transação.
    const ids = [...new Set(r.citacoes.map((c) => c.materialId))];
    if (ids.length) {
      const ok = await t.query<{ id: string }>(
        `SELECT id FROM materiais WHERE id = ANY($1::uuid[]) AND status = 'pronto' FOR SHARE`,
        [ids],
      );
      if (ok.length !== ids.length) throw new MaterialRetirado();
    }
    const novaPergunta = r.manterPerguntaInicial ? s.pergunta_inicial : (s.pergunta_inicial ?? mensagem.slice(0, 4000));
    const upd = await t.query<{ lock_version: number }>(
      `UPDATE sessoes SET nivel_pista = $3, nivel_max = $4, tentativas_incorretas = $5, estado = $6,
              pergunta_inicial = $7, lock_version = lock_version + 1, atualizada_em = now()
        WHERE id = $1 AND lock_version = $2
        RETURNING lock_version`,
      [s.id, s.lock_version, r.decisao.nivel, r.decisao.nivelMax, r.decisao.tentativas, r.decisao.estado, novaPergunta],
    );
    if (upd.length === 0) throw new ErroTurno(409, "conflito_sessao", "A sessão mudou durante o processamento. Tente de novo.");

    const pos = await t.one<{ p: number }>(`SELECT COALESCE(MAX(posicao), 0)::int AS p FROM mensagens WHERE sessao_id = $1`, [s.id]);
    const idAluno = uuid();
    const idTutor = uuid();
    await t.query(
      `INSERT INTO mensagens (id, sessao_id, turno_id, autor, conteudo, tipo, posicao) VALUES ($1,$2,$3,'aluno',$4,'aluno',$5)`,
      [idAluno, s.id, base.turnoId, mensagem, pos!.p + 1],
    );
    await t.query(
      `INSERT INTO mensagens (id, sessao_id, turno_id, autor, conteudo, pergunta, nivel, tipo, posicao)
       VALUES ($1,$2,$3,'tutor',$4,$5,$6,$7,$8)`,
      [idTutor, s.id, base.turnoId, r.fala.texto, r.fala.pergunta, r.decisao.nivel, r.tipo, pos!.p + 2],
    );
    for (const ci of r.citacoes) {
      await t.query(
        `INSERT INTO citacoes (id, mensagem_id, chunk_id, material_id, material_versao, pagina, trecho, ref, ordem)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [uuid(), idTutor, ci.chunkId, ci.materialId, ci.materialVersao, ci.pagina, ci.trecho, ci.ref, ci.ordem],
      );
    }
    if (r.registrarAnalise) {
      // Uma análise ativa por mensagem do aluno; desconhecida fica com entendeu = NULL (RN-12).
      await t.query(
        `INSERT INTO analises (id, turno_id, mensagem_id, sessao_id, turma_id, topico_id, aluno_id, conceito_id, categoria,
                               entendeu, tipo_erro, pediu_resposta, schema_version, versao_modelo, simulado)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          uuid(), base.turnoId, idAluno, s.id, s.turma_id, s.topico_id, s.aluno_id, r.analise?.conceito_id ?? null,
          r.analise?.categoria ?? "desconhecida", r.analise?.entendeu ?? null, r.analise?.tipo_erro ?? null,
          r.analise?.pediu_resposta ?? false, config.ia.versaoSchemaAvaliador, ctx.ia.modelo, s.simulado,
        ],
      );
      await t.query(`INSERT INTO eventos (id, turno_id, tipo, dados) VALUES ($1,$2,'analise',$3) ON CONFLICT DO NOTHING`, [
        uuid(),
        base.turnoId,
        JSON.stringify({ contou_tentativa: r.decisao.contouTentativa, nivel: r.decisao.nivel }),
      ]);
    }
    await t.query(
      `UPDATE turnos SET status = 'concluido', tipo_resposta = $2, motivo = $3, nivel_aplicado = $4, versoes = $5,
              retrieval = $6, concluido_em = now() WHERE id = $1`,
      [base.turnoId, r.tipo, r.motivo, r.decisao.nivel, JSON.stringify(base.versoes), JSON.stringify(base.retrieval)],
    );
    return {
      turnoId: base.turnoId,
      tipo: r.tipo,
      motivo: r.motivo,
      mensagemTutor: { id: idTutor, conteudo: r.fala.texto, pergunta: r.fala.pergunta, nivel: r.decisao.nivel },
      citacoes: r.citacoes,
      sessao: {
        nivel: r.decisao.nivel,
        estado: r.decisao.estado,
        tentativas: r.decisao.tentativas,
        lockVersion: upd[0]!.lock_version,
      },
    };
  });
}

export { ErroProvedor };
