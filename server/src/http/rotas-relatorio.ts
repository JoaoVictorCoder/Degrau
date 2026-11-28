// Painel do professor (RF-35..38, RF-45 determinístico). Fórmulas da seção 19:
// Dificuldade(c) = 100 × falsas / (falsas + verdadeiras); desconhecidas ficam
// fora do denominador e aparecem como cobertura. Alunos = pessoas distintas.
// Dados simulados e reais nunca se misturam (RN-14).
import type { FastifyInstance } from "fastify";
import { z } from "zod/v4";
import { config } from "../config.ts";
import type { Ctx } from "../contexto.ts";
import type { Db } from "../db/index.ts";
import { anonimizar, normalizarTexto } from "../lib/util.ts";
import { exigirUsuario, turmaDoProfessor } from "./auth.ts";
import { uuidParam } from "./rotas-identidade.ts";

const Filtro = z.object({
  topico_id: z.string().uuid().optional(),
  inicio: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  fim: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), // exclusivo
  dados: z.enum(["simulados", "reais"]).optional(),
});

function isoDia(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export interface Relatorio {
  periodo: { inicio: string; fim: string; fuso: string; fim_exclusivo: true };
  dados: "simulados" | "reais";
  disponivel: { simulados: boolean; reais: boolean };
  atualizado_em: string;
  resumo: { sessoes: number; resolvidas: number; pct_resolvidas: number | null; alunos_ativos: number; alunos_em_apoio: number };
  cobertura: { avaliaveis: number; conhecidas: number; desconhecidas: number; pct: number | null };
  conceitos: {
    id: string;
    nome: string;
    falsas: number;
    verdadeiras: number;
    desconhecidas: number;
    n: number;
    pct_dificuldade: number | null;
    alunos: number;
  }[];
  faq: { conceito: string | null; exemplo: string; alunos: number; mensagens: number }[];
  apoio: { aluno_id: string; nome: string; motivo: string; sem_resolucao: number; profundas: number; sessoes: number }[];
  insight: { texto: string; fonte: string } | null;
}

export async function gerarRelatorio(
  db: Db,
  turma: { id: string; fuso: string },
  f: z.infer<typeof Filtro>,
): Promise<Relatorio> {
  const hoje = new Date();
  const fim = f.fim ?? isoDia(new Date(hoje.getTime() + 86_400_000));
  const inicio = f.inicio ?? isoDia(new Date(new Date(fim).getTime() - 7 * 86_400_000));
  const topico = f.topico_id ?? null;

  const disp = await db.one<{ sim: boolean; reais: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM sessoes WHERE turma_id = $1 AND simulado) AS sim,
            EXISTS (SELECT 1 FROM sessoes WHERE turma_id = $1 AND NOT simulado) AS reais`,
    [turma.id],
  );
  const dados = f.dados ?? (disp!.reais || !disp!.sim ? "reais" : "simulados");
  const sim = dados === "simulados";
  // Limites convertidos do fuso da turma para UTC: [inicio, fim).
  const P = [turma.id, topico, inicio, fim, turma.fuso, sim] as const;
  const janela = `($3::timestamp AT TIME ZONE $5) AND a.criada_em < ($4::timestamp AT TIME ZONE $5)`;

  const conceitos = await db.query<Relatorio["conceitos"][number]>(
    `SELECT COALESCE(c2.id, c.id) AS id, COALESCE(c2.nome, c.nome) AS nome,
            count(*) FILTER (WHERE a.entendeu = false)::int AS falsas,
            count(*) FILTER (WHERE a.entendeu = true)::int AS verdadeiras,
            count(*) FILTER (WHERE a.entendeu IS NULL)::int AS desconhecidas,
            count(DISTINCT a.aluno_id) FILTER (WHERE a.entendeu IS NOT NULL)::int AS alunos
       FROM analises a
       JOIN conceitos c ON c.id = a.conceito_id
       LEFT JOIN conceitos c2 ON c2.id = c.unificado_em
      WHERE a.turma_id = $1 AND ($2::uuid IS NULL OR a.topico_id = $2::uuid)
        AND a.estado = 'ativa' AND a.categoria IN ('resposta', 'desconhecida') AND a.simulado = $6
        AND a.criada_em >= ${janela}
      GROUP BY 1, 2`,
    [...P],
  );
  for (const c of conceitos) {
    c.n = c.falsas + c.verdadeiras;
    c.pct_dificuldade = c.n > 0 ? Math.round((100 * c.falsas) / c.n) : null;
  }
  conceitos.sort((a, b) => (b.pct_dificuldade ?? -1) - (a.pct_dificuldade ?? -1) || b.n - a.n);

  const cob = await db.one<{ total: number; conhecidas: number }>(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE a.entendeu IS NOT NULL)::int AS conhecidas
       FROM analises a
      WHERE a.turma_id = $1 AND ($2::uuid IS NULL OR a.topico_id = $2::uuid) AND a.estado = 'ativa'
        AND a.categoria IN ('resposta', 'desconhecida') AND a.simulado = $6 AND a.criada_em >= ${janela}`,
    [...P],
  );

  const ses = await db.one<{ total: number; resolvidas: number; alunos: number }>(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE s.estado = 'resolvida')::int AS resolvidas,
            count(DISTINCT s.aluno_id)::int AS alunos
       FROM sessoes s
      WHERE s.turma_id = $1 AND ($2::uuid IS NULL OR s.topico_id = $2::uuid) AND s.simulado = $6
        AND s.pergunta_inicial IS NOT NULL
        AND s.criada_em >= ($3::timestamp AT TIME ZONE $5) AND s.criada_em < ($4::timestamp AT TIME ZONE $5)`,
    [...P],
  );

  // FAQ básica: conceito principal + pergunta normalizada (DEC-08).
  const perguntas = await db.query<{ texto: string; aluno_id: string; conceito: string | null }>(
    `SELECT m.conteudo AS texto, a.aluno_id, COALESCE(c2.nome, c.nome) AS conceito
       FROM analises a
       JOIN mensagens m ON m.id = a.mensagem_id
       LEFT JOIN conceitos c ON c.id = a.conceito_id
       LEFT JOIN conceitos c2 ON c2.id = c.unificado_em
      WHERE a.turma_id = $1 AND ($2::uuid IS NULL OR a.topico_id = $2::uuid) AND a.estado = 'ativa'
        AND a.categoria IN ('pergunta', 'pedido_resposta') AND a.simulado = $6 AND a.criada_em >= ${janela}`,
    [...P],
  );
  const grupos = new Map<string, { conceito: string | null; exemplo: string; alunos: Set<string>; mensagens: number }>();
  for (const p of perguntas) {
    const chave = `${p.conceito ?? "-"}|${normalizarTexto(p.texto)}`;
    const g = grupos.get(chave) ?? { conceito: p.conceito, exemplo: anonimizar(p.texto), alunos: new Set(), mensagens: 0 };
    g.alunos.add(p.aluno_id);
    g.mensagens++;
    grupos.set(chave, g);
  }
  const faq = [...grupos.values()]
    .filter((g) => g.alunos.size >= 2 || g.mensagens >= 2)
    .map((g) => ({ conceito: g.conceito, exemplo: g.exemplo, alunos: g.alunos.size, mensagens: g.mensagens }))
    .sort((a, b) => b.alunos - a.alunos || b.mensagens - a.mensagens)
    .slice(0, 6);

  // Sinal de apoio (RN-15): janela móvel de 7 dias terminando em `fim`.
  const apoioRows = await db.query<{ aluno_id: string; nome: string; sem_resolucao: number; profundas: number; sessoes: number }>(
    `SELECT u.id AS aluno_id, u.nome,
            count(*) FILTER (WHERE s.estado = 'encerrada_sem_resolucao')::int AS sem_resolucao,
            count(*) FILTER (WHERE s.nivel_max >= $7)::int AS profundas,
            count(*)::int AS sessoes
       FROM sessoes s JOIN usuarios u ON u.id = s.aluno_id
      WHERE s.turma_id = $1 AND $3::text IS NOT NULL AND ($2::uuid IS NULL OR s.topico_id = $2::uuid) AND s.simulado = $6
        AND s.criada_em >= (($4::timestamp - interval '${config.apoio.janelaDias} days') AT TIME ZONE $5)
        AND s.criada_em < ($4::timestamp AT TIME ZONE $5)
      GROUP BY u.id, u.nome
     HAVING count(*) FILTER (WHERE s.estado = 'encerrada_sem_resolucao') >= $8
         OR count(*) FILTER (WHERE s.nivel_max >= $7) >= $8
      ORDER BY 3 DESC, 4 DESC`,
    [...P, config.apoio.nivelProfundo, config.apoio.limiarSessoes],
  );
  const apoio = apoioRows.map((r) => ({
    ...r,
    motivo: [
      r.sem_resolucao >= config.apoio.limiarSessoes ? `${r.sem_resolucao} dúvidas encerradas sem resolução` : null,
      r.profundas >= config.apoio.limiarSessoes ? `chegou ao nível ${config.apoio.nivelProfundo}+ em ${r.profundas} de ${r.sessoes} dúvidas` : null,
    ]
      .filter(Boolean)
      .join(" · ") + ` (últimos ${config.apoio.janelaDias} dias)`,
  }));

  // Sugestão automática determinística: só usa números desta consulta (RF-45).
  let insight: Relatorio["insight"] = null;
  const comAmostra = conceitos.filter((c) => c.n >= 5 && c.pct_dificuldade !== null);
  const topo = comAmostra[0];
  if (topo && (topo.pct_dificuldade ?? 0) >= 40) {
    const pag = await db.one<{ titulo: string; pagina: number; usos: number }>(
      `SELECT mt.titulo, ci.pagina, count(*)::int AS usos
         FROM analises a
         JOIN conceitos c ON c.id = a.conceito_id
         JOIN mensagens mt_tutor ON mt_tutor.turno_id = a.turno_id AND mt_tutor.autor = 'tutor'
         JOIN citacoes ci ON ci.mensagem_id = mt_tutor.id
         JOIN materiais mt ON mt.id = ci.material_id AND mt.status = 'pronto'
        WHERE a.turma_id = $1 AND COALESCE(c.unificado_em, c.id) = $2 AND a.simulado = $3
        GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 1`,
      [turma.id, topo.id, sim],
    );
    const melhor = comAmostra[comAmostra.length - 1];
    const partes = [
      `${topo.nome.charAt(0).toUpperCase() + topo.nome.slice(1)} concentra a maior dificuldade: ${topo.pct_dificuldade}% das respostas avaliadas indicam que o aluno ainda não entendeu (n=${topo.n}, ${topo.alunos} alunos).`,
    ];
    if (melhor && melhor.id !== topo.id) partes.push(`O conceito com menos dificuldade é ${melhor.nome} (${melhor.pct_dificuldade}%).`);
    if (pag) partes.push(`Sugestão: revisar a página ${pag.pagina} de “${pag.titulo}”, o trecho que o tutor mais citou nessas dúvidas.`);
    insight = { texto: partes.join(" "), fonte: "Sugestão automática calculada a partir dos agregados deste painel." };
  }

  const total = cob!.total;
  return {
    periodo: { inicio, fim, fuso: turma.fuso, fim_exclusivo: true },
    dados,
    disponivel: { simulados: disp!.sim, reais: disp!.reais },
    atualizado_em: new Date().toISOString(),
    resumo: {
      sessoes: ses!.total,
      resolvidas: ses!.resolvidas,
      pct_resolvidas: ses!.total > 0 ? Math.round((100 * ses!.resolvidas) / ses!.total) : null,
      alunos_ativos: ses!.alunos,
      alunos_em_apoio: apoio.length,
    },
    cobertura: {
      avaliaveis: total,
      conhecidas: cob!.conhecidas,
      desconhecidas: total - cob!.conhecidas,
      pct: total > 0 ? Math.round((100 * cob!.conhecidas) / total) : null,
    },
    conceitos,
    faq,
    apoio,
    insight,
  };
}

export async function rotasRelatorio(app: FastifyInstance, ctx: Ctx) {
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/v1/turmas/:id/relatorio", async (req) => {
    const u = exigirUsuario(req);
    const t = await turmaDoProfessor(ctx.db, u, uuidParam(req.params.id));
    const f = Filtro.parse(req.query);
    if (f.inicio && f.fim && f.inicio >= f.fim) {
      return { erro: "periodo_invalido" };
    }
    return { relatorio: await gerarRelatorio(ctx.db, t, f) };
  });
}
