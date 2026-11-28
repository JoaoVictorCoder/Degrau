// Armazenamento privado dos PDFs no próprio banco (bytea). O acesso passa
// sempre pela API, que valida o vínculo antes de ler (RF-20, RNF-04).
import type { Db } from "../db/index.ts";

export async function gravarArquivo(db: Db, storageKey: string, buf: Buffer): Promise<void> {
  await db.query(
    `INSERT INTO arquivos_materiais (storage_key, conteudo, tamanho) VALUES ($1, $2, $3)
     ON CONFLICT (storage_key) DO NOTHING`,
    [storageKey, buf, buf.length],
  );
}

export async function lerArquivo(db: Db, storageKey: string): Promise<Buffer | null> {
  const r = await db.one<{ conteudo: Uint8Array }>(`SELECT conteudo FROM arquivos_materiais WHERE storage_key = $1`, [storageKey]);
  return r ? Buffer.from(r.conteudo) : null;
}
