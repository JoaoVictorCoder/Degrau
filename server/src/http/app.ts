import fs from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { ZodError } from "zod/v4";
import { config, RAIZ_PROJETO } from "../config.ts";
import type { Ctx } from "../contexto.ts";
import { ErroApi, uuid } from "../lib/util.ts";
import { carregarUsuario } from "./auth.ts";
import { rotasIdentidade } from "./rotas-identidade.ts";
import { rotasMateriais } from "./rotas-materiais.ts";
import { rotasTutor } from "./rotas-tutor.ts";
import { rotasRelatorio } from "./rotas-relatorio.ts";
import { rotasAtividades } from "./rotas-atividades.ts";

const SEM_CSRF = new Set(["/api/v1/auth/login", "/api/v1/auth/register"]);

export async function criarApp(ctx: Ctx, opts: { logger?: boolean; servirWeb?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger
      ? {
          // RNF-19: logs sem conteúdo pessoal — nunca corpo, cookie ou senha.
          redact: ["req.headers.cookie", "req.headers.authorization", "req.headers['x-csrf-token']"],
          serializers: {
            req: (r) => ({ method: r.method, url: r.url.split("?")[0], request_id: r.id }),
            res: (r) => ({ statusCode: r.statusCode }),
          },
        }
      : false,
    genReqId: () => uuid(),
    trustProxy: true,
    bodyLimit: 64 * 1024,
  });

  await app.register(cookie);
  await app.register(multipart, {
    limits: { fileSize: config.arquivo.maxBytes, files: 1, fields: 5, fieldSize: 1024 },
  });

  app.addHook("onRequest", async (req, reply) => {
    reply.header("x-request-id", req.id);
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "same-origin");
    reply.header("x-frame-options", "SAMEORIGIN");

    // CORS somente para origens explícitas (RNF-03); a web é servida na mesma origem.
    const origem = req.headers.origin;
    if (origem && config.origensPermitidas.includes(origem)) {
      reply.header("access-control-allow-origin", origem);
      reply.header("access-control-allow-credentials", "true");
      reply.header("vary", "Origin");
      if (req.method === "OPTIONS") {
        reply.header("access-control-allow-methods", "GET,POST,PATCH,DELETE");
        reply.header("access-control-allow-headers", "content-type,x-csrf-token,idempotency-key");
        return reply.code(204).send();
      }
    }
    if (!req.url.startsWith("/api/")) return;

    req.usuario = await carregarUsuario(ctx.db, req);

    const mutacao = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    if (mutacao) {
      // Rejeita origem cruzada não permitida mesmo antes do CSRF.
      if (origem && !config.origensPermitidas.includes(origem) && !mesmaOrigem(origem, req.headers.host)) {
        throw new ErroApi(403, "origem_negada", "Origem não permitida.");
      }
      const rota = req.url.split("?")[0]!;
      if (!SEM_CSRF.has(rota) && req.usuario && req.headers["x-csrf-token"] !== req.usuario.csrf) {
        throw new ErroApi(403, "csrf", "Token CSRF ausente ou inválido. Recarregue a página.");
      }
    }
  });

  app.setErrorHandler((err, req, reply) => {
    const base = { request_id: req.id };
    if (err instanceof ErroApi) {
      return reply.code(err.status).send({ codigo: err.codigo, mensagem: err.message, ...base, detalhes_seguro: err.detalhes ?? null });
    }
    if (err instanceof ZodError) {
      return reply.code(422).send({
        codigo: "validacao",
        mensagem: "Dados inválidos.",
        ...base,
        detalhes_seguro: { campos: err.issues.map((i) => ({ campo: i.path.join("."), mensagem: i.message })) },
      });
    }
    const e = err as { code?: string; statusCode?: number; message: string };
    if (e.code === "FST_REQ_FILE_TOO_LARGE" || e.statusCode === 413) {
      return reply.code(413).send({ codigo: "arquivo_grande", mensagem: "Arquivo acima do limite de 20 MB.", ...base, detalhes_seguro: null });
    }
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ codigo: "requisicao_invalida", mensagem: "Requisição inválida.", ...base, detalhes_seguro: null });
    }
    req.log?.error({ err: { message: e.message, code: e.code }, request_id: req.id }, "erro interno");
    ctx.log.error({ request_id: req.id, erro: e.message }, "erro interno");
    return reply.code(500).send({ codigo: "erro_interno", mensagem: "Erro interno. Tente novamente.", ...base, detalhes_seguro: null });
  });

  // Saúde e prontidão (RF-40): readiness depende do banco.
  app.get("/api/v1/health", async () => ({ status: "ok" }));
  app.get("/api/v1/ready", async (_req, reply) => {
    try {
      await ctx.db.query("SELECT 1");
      return { status: "pronto", ia: ctx.ia.nome, embeddings: ctx.emb.modelo, ambiente: config.ambiente };
    } catch {
      return reply.code(503).send({ status: "indisponivel" });
    }
  });

  await rotasIdentidade(app, ctx);
  await rotasMateriais(app, ctx);
  await rotasTutor(app, ctx);
  await rotasRelatorio(app, ctx);
  await rotasAtividades(app, ctx);

  const dist = path.join(RAIZ_PROJETO, "web", "dist");
  if (opts.servirWeb !== false && fs.existsSync(dist)) {
    await app.register(fastifyStatic, { root: dist, wildcard: false });
    // Página pública do projeto (o que faz e para quem), sem login.
    app.get("/sobre", (_req, reply) => reply.sendFile("sobre.html"));
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/") || req.method !== "GET") {
        return reply.code(404).send({ codigo: "nao_encontrado", mensagem: "Rota inexistente.", request_id: req.id, detalhes_seguro: null });
      }
      return reply.sendFile("index.html");
    });
  }
  return app;
}

function mesmaOrigem(origem: string, host: string | undefined): boolean {
  try {
    return new URL(origem).host === host;
  } catch {
    return false;
  }
}
