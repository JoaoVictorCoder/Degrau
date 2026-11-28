// Adaptador mínimo sobre PostgreSQL. Em produção/Compose usa `pg` com um
// Postgres real + pgvector; sem DATABASE_URL usa PGlite (Postgres em WASM com
// a extensão vector), o que permite rodar a demo sem instalar nada.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  exec(sql: string): Promise<void>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly tipo: "pg" | "pglite";
}

type Executor = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
};

function envolver(ex: Executor, tipo: Db["tipo"], tx: Db["tx"], exec: Db["exec"], close: Db["close"]): Db {
  return {
    tipo,
    async query<T>(sql: string, params: unknown[] = []) {
      const r = await ex.query(sql, params);
      return r.rows as T[];
    },
    async one<T>(sql: string, params: unknown[] = []) {
      const r = await ex.query(sql, params);
      return r.rows[0] as T | undefined;
    },
    exec,
    tx,
    close,
  };
}

export async function abrirBanco(opts: { url?: string; dir?: string; memoria?: boolean }): Promise<Db> {
  if (opts.url) {
    const pg = await import("pg");
    const pool = new pg.default.Pool({
      connectionString: opts.url,
      max: 10,
      keepAlive: true,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
    // Conexão ociosa derrubada pelo servidor emite 'error' no pool; sem este
    // handler o processo inteiro cairia. O pool descarta o cliente e segue.
    pool.on("error", (e) => console.warn(JSON.stringify({ nivel: "warn", msg: "conexão do pool encerrada", erro: e.message })));
    const close = async () => pool.end();
    const exec = async (sql: string) => {
      await pool.query(sql);
    };
    const tx = async <T>(fn: (db: Db) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const inner = envolver(
          client,
          "pg",
          () => Promise.reject(new Error("transação aninhada não suportada")),
          async (s) => {
            await client.query(s);
          },
          async () => {},
        );
        const r = await fn(inner);
        await client.query("COMMIT");
        return r;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    };
    return envolver(pool, "pg", tx, exec, close);
  }

  const { PGlite } = await import("@electric-sql/pglite");
  const { vector } = await import("@electric-sql/pglite/vector");
  let dataDir = "memory://";
  if (!opts.memoria && opts.dir) {
    fs.mkdirSync(opts.dir, { recursive: true });
    dataDir = opts.dir;
  }
  const lite = new PGlite(dataDir, { extensions: { vector } });
  await lite.waitReady;
  const exec = async (sql: string) => {
    await lite.exec(sql);
  };
  const close = async () => lite.close();
  const tx = async <T>(fn: (db: Db) => Promise<T>): Promise<T> =>
    lite.transaction(async (t) =>
      fn(
        envolver(
          t,
          "pglite",
          () => Promise.reject(new Error("transação aninhada não suportada")),
          async (s) => {
            await t.exec(s);
          },
          async () => {},
        ),
      ),
    );
  return envolver(lite, "pglite", tx, exec, close);
}

const here = path.dirname(fileURLToPath(import.meta.url));

/** Aplica as migrations em ordem, registrando-as em schema_migrations. */
export async function migrar(db: Db): Promise<string[]> {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    versao text PRIMARY KEY, aplicada_em timestamptz NOT NULL DEFAULT now())`);
  const dir = path.join(here, "migrations");
  const arquivos = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const aplicadas = new Set(
    (await db.query<{ versao: string }>("SELECT versao FROM schema_migrations")).map((r) => r.versao),
  );
  const novas: string[] = [];
  for (const arq of arquivos) {
    if (aplicadas.has(arq)) continue;
    const sql = fs.readFileSync(path.join(dir, arq), "utf8");
    await db.tx(async (t) => {
      await t.exec(sql);
      await t.query("INSERT INTO schema_migrations (versao) VALUES ($1)", [arq]);
    });
    novas.push(arq);
  }
  return novas;
}

export function vetorSql(v: number[]): string {
  return `[${v.map((x) => (Number.isFinite(x) ? x.toFixed(6) : "0")).join(",")}]`;
}
