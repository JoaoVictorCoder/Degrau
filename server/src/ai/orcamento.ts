// Orçamento de IA (RN-16, RNF-12): reserva atômica antes de cada chamada,
// reconciliação com o consumo real depois. Sem saldo, nenhuma chamada começa.
import { config } from "../config.ts";
import type { Db } from "../db/index.ts";
import { uuid } from "../lib/util.ts";
import type { Uso } from "./tipos.ts";

export async function reservar(
  db: Db,
  args: { turmaId: string; tipo: string; modelo: string; estimativa: number; turnoId?: string; jobId?: string },
): Promise<string | null> {
  return db.tx(async (t) => {
    // Serializa reservas da mesma turma.
    const turma = await t.one<{ fuso: string }>("SELECT fuso FROM turmas WHERE id = $1 FOR UPDATE", [args.turmaId]);
    if (!turma) return null;
    const r = await t.one<{ total: string }>(
      `SELECT COALESCE(SUM(CASE WHEN estado = 'reservado' THEN tokens_reservados
                                ELSE tokens_entrada + tokens_saida END), 0)::text AS total
         FROM uso_ia
        WHERE turma_id = $1 AND estado <> 'cancelado'
          AND criado_em >= (date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)`,
      [args.turmaId, turma.fuso],
    );
    if (Number(r?.total ?? 0) + args.estimativa > config.limites.tokensPorTurmaDia) return null;
    const id = uuid();
    await t.query(
      `INSERT INTO uso_ia (id, turma_id, turno_id, job_id, tipo, modelo, estado, tokens_reservados)
       VALUES ($1, $2, $3, $4, $5, $6, 'reservado', $7)`,
      [id, args.turmaId, args.turnoId ?? null, args.jobId ?? null, args.tipo, args.modelo, args.estimativa],
    );
    return id;
  });
}

export async function confirmar(db: Db, id: string, uso: Uso): Promise<void> {
  await db.query(
    `UPDATE uso_ia SET estado = 'confirmado', modelo = $2, tokens_entrada = $3, tokens_saida = $4 WHERE id = $1`,
    [id, uso.modelo, uso.entrada, uso.saida],
  );
}

export async function cancelar(db: Db, id: string): Promise<void> {
  await db.query(`UPDATE uso_ia SET estado = 'cancelado' WHERE id = $1`, [id]);
}

export class OrcamentoEsgotado extends Error {}

/** Executa `fn` sob uma reserva; cancela se falhar antes de consumir. */
export async function comOrcamento<T extends { uso: Uso }>(
  db: Db,
  args: Parameters<typeof reservar>[1],
  fn: () => Promise<T>,
): Promise<T> {
  const id = await reservar(db, args);
  if (!id) throw new OrcamentoEsgotado("orçamento esgotado");
  try {
    const r = await fn();
    await confirmar(db, id, r.uso);
    return r;
  } catch (e) {
    // Chamada falhou sem resposta (erro de rede/provedor): libera a reserva.
    await cancelar(db, id);
    throw e;
  }
}
