import { config } from "./config.ts";
import { criarCtx } from "./contexto.ts";
import { criarApp } from "./http/app.ts";
import { iniciarWorker } from "./ingestao/worker.ts";
import { garantirSeed } from "./seed/seed.ts";

const ctx = await criarCtx();
if (config.ambiente === "demo") await garantirSeed(ctx);
const pararWorker = iniciarWorker(ctx);
const app = await criarApp(ctx, { logger: true });

await app.listen({ port: config.porta, host: config.host });
ctx.log.info({
  msg: "Tutor Socrático no ar",
  porta: config.porta,
  ambiente: config.ambiente,
  banco: ctx.db.tipo,
  ia: `${ctx.ia.nome}:${ctx.ia.modelo}`,
  embeddings: ctx.emb.modelo,
  limiar: ctx.limiar,
});

async function encerrar() {
  pararWorker();
  await app.close();
  await ctx.db.close();
  process.exit(0);
}
process.on("SIGINT", encerrar);
process.on("SIGTERM", encerrar);
