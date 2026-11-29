// Recuperação contextual (RF-18): top-k por similaridade de cosseno, SEMPRE
// filtrada por turma + tópico + material pronto + mesmo modelo de embedding.
// O filtro de turma vem do servidor (sessão validada), nunca do cliente (RN-02).
import type { Ctx } from "../contexto.ts";
import { vetorSql } from "../db/index.ts";
import type { Trecho } from "../ai/tipos.ts";

interface Linha {
  id: string;
  material_id: string;
  versao: number;
  titulo: string;
  pagina_inicio: number;
  pagina_fim: number;
  ancoras: { pagina: number; inicio: number }[] | string;
  conteudo: string;
  score: number;
}

export async function buscarTrechos(
  ctx: Ctx,
  escopo: { turmaId: string; topicoId: string },
  consulta: string,
  k = 5,
): Promise<Trecho[]> {
  const [vetor] = await ctx.emb.embed([consulta], "query");
  const linhas = await ctx.db.query<Linha>(
    `SELECT c.id, c.material_id, m.versao, m.titulo, c.pagina_inicio, c.pagina_fim, c.ancoras, c.conteudo,
            (1 - (c.embedding <=> $1::vector))::float8 AS score
       FROM chunks c
       JOIN materiais m ON m.id = c.material_id
      WHERE c.turma_id = $2 AND c.topico_id = $3
        AND m.turma_id = $2 AND m.status = 'pronto'
        AND c.embedding_modelo = $4
      ORDER BY c.embedding <=> $1::vector
      LIMIT $5`,
    [vetorSql(vetor!), escopo.turmaId, escopo.topicoId, ctx.emb.modelo, k],
  );
  return linhas.map((l, i) => ({
    ref: `C${i + 1}`,
    chunkId: l.id,
    materialId: l.material_id,
    materialVersao: l.versao,
    titulo: l.titulo,
    paginaInicio: l.pagina_inicio,
    paginaFim: l.pagina_fim,
    ancoras: typeof l.ancoras === "string" ? JSON.parse(l.ancoras) : l.ancoras,
    conteudo: l.conteudo,
    score: Number(l.score),
  }));
}

/** Revalida, antes do commit, que os materiais citados continuam elegíveis (RI-09). */
export async function materiaisAindaElegiveis(ctx: Ctx, materialIds: string[]): Promise<boolean> {
  if (materialIds.length === 0) return true;
  const r = await ctx.db.query<{ id: string }>(
    `SELECT id FROM materiais WHERE id = ANY($1::uuid[]) AND status = 'pronto'`,
    [[...new Set(materialIds)]],
  );
  return r.length === new Set(materialIds).size;
}
