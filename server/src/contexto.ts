import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";
import { abrirBanco, migrar, type Db } from "./db/index.ts";
import { ProvedorAnthropic } from "./ai/anthropic.ts";
import { ProvedorMock } from "./ai/mock.ts";
import { ProvedorGemini } from "./ai/gemini.ts";
import { ProvedorComReserva } from "./ai/reserva.ts";
import { EmbeddingsHash, EmbeddingsLocal, limiarPadrao } from "./ai/embeddings.ts";
import type { ProvedorEmbeddings, ProvedorIA } from "./ai/tipos.ts";

export interface Logger {
  info(obj: object | string, msg?: string): void;
  warn(obj: object | string, msg?: string): void;
  error(obj: object | string, msg?: string): void;
}

/** Dependências da aplicação, injetáveis em testes. */
export interface Ctx {
  db: Db;
  ia: ProvedorIA;
  emb: ProvedorEmbeddings;
  limiar: number;
  dirArquivos: string;
  log: Logger;
}

export const logConsole: Logger = {
  info: (o, m) => console.log(JSON.stringify({ nivel: "info", ...(typeof o === "string" ? { msg: o } : o), msg2: m })),
  warn: (o, m) => console.warn(JSON.stringify({ nivel: "warn", ...(typeof o === "string" ? { msg: o } : o), msg2: m })),
  error: (o, m) => console.error(JSON.stringify({ nivel: "error", ...(typeof o === "string" ? { msg: o } : o), msg2: m })),
};

export function criarIA(): ProvedorIA {
  const real = criarProvedorReal();
  if (!real) return new ProvedorMock();
  return config.ia.reservaMock ? new ProvedorComReserva({ principal: real, reserva: new ProvedorMock() }) : real;
}

function criarProvedorReal(): ProvedorIA | null {
  if (config.ia.provedor === "gemini") {
    return new ProvedorGemini({
      chave: process.env.GEMINI_API_KEY ?? "",
      modelo: config.ia.geminiModelo,
      modeloAvaliador: config.ia.geminiModeloAvaliador,
      timeoutMs: 12_000,
    });
  }
  if (config.ia.provedor === "anthropic") {
    return new ProvedorAnthropic({
      modelo: config.ia.modelo,
      modeloAvaliador: config.ia.modeloAvaliador,
      timeoutMs: 40_000,
      fallbackServidor: config.ia.fallbackServidor,
    });
  }
  return null;
}

export function criarEmbeddings(): ProvedorEmbeddings {
  return config.embeddings.provedor === "local" ? new EmbeddingsLocal() : new EmbeddingsHash();
}

export async function criarCtx(over: Partial<Ctx> & { memoria?: boolean } = {}): Promise<Ctx> {
  const usaPglite = !over.db && !config.databaseUrl && !over.memoria;
  if (usaPglite) prepararDiretorioPglite();
  const db =
    over.db ??
    (await abrirBanco({
      url: config.databaseUrl || undefined,
      dir: path.join(config.dataDir, "pg"),
      memoria: over.memoria,
    }));
  if (usaPglite) {
    const fechar = db.close.bind(db);
    (db as { close: () => Promise<void> }).close = async () => {
      await fechar();
      fs.rmSync(TRAVA(), { force: true });
    };
  }
  await migrar(db);
  const emb = over.emb ?? criarEmbeddings();
  return {
    db,
    ia: over.ia ?? criarIA(),
    emb,
    limiar: over.limiar ?? config.embeddings.limiar ?? limiarPadrao(emb.modelo),
    dirArquivos: over.dirArquivos ?? path.join(config.dataDir, "arquivos"),
    log: over.log ?? logConsole,
  };
}

const TRAVA = () => path.join(config.dataDir, "pg.lock");

function processoVivo(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * PGlite é um banco de processo único gravado em disco. Um encerramento
 * forçado (kill -9, queda de energia) pode deixar o diretório inconsistente.
 * A trava detecta isso: no modo demo, os dados danificados são arquivados e a
 * base fictícia é recriada pelo seed. Fora da demo, o servidor recusa subir.
 */
function prepararDiretorioPglite() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const trava = TRAVA();
  if (fs.existsSync(trava)) {
    const pid = Number(fs.readFileSync(trava, "utf8"));
    if (pid && pid !== process.pid && processoVivo(pid)) {
      throw new Error(`Outro processo (pid ${pid}) já usa ${config.dataDir}. PGlite aceita um processo por diretório.`);
    }
    const dir = path.join(config.dataDir, "pg");
    if (fs.existsSync(dir)) {
      if (config.ambiente !== "demo") {
        throw new Error(`Encerramento anterior não foi limpo (${trava}). Verifique ${dir} antes de subir.`);
      }
      const destino = path.join(config.dataDir, `pg-danificado-${Date.now()}`);
      fs.renameSync(dir, destino);
      logConsole.warn({ msg: "Encerramento anterior não foi limpo; base demo arquivada e recriada.", arquivado_em: destino });
    }
  }
  fs.writeFileSync(trava, String(process.pid));
}
