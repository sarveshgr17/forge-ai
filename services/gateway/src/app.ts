import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import replyFrom from "@fastify/reply-from";
import { AppError, type ErrorResponse } from "@forge/common";
import {
  createLoggerOptions,
  registerErrorHandlers,
  registerHealthRoutes,
  requestIdPlugin,
  type HealthCheckFn,
} from "@forge/common/server";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { verifyBearerToken } from "./auth.js";
import {
  isAuthRateLimitedRoute,
  isPublicGatewayRoute,
  resolveUpstream,
  stripApiPrefix,
} from "./routing.js";

export interface GatewayDeps {
  checkRedis: HealthCheckFn;
  redis: Redis;
  jwtSecret: string;
  accountUrl: string;
  workspaceUrl: string;
  intelligenceUrl: string;
  webOrigin: string;
  logLevel?: string;
}

export function buildApp(deps: GatewayDeps) {
  const app = Fastify({
    logger: createLoggerOptions(deps.logLevel ?? "info", "gateway"),
    trustProxy: true,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.register(requestIdPlugin);
  registerErrorHandlers(app);

  app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) {
        cb(null, false);
        return;
      }
      cb(null, origin === deps.webOrigin ? deps.webOrigin : false);
    },
    credentials: true,
  });

  app.register(rateLimit, {
    redis: deps.redis,
    nameSpace: "rl:",
    timeWindow: 60_000,
    allowList: (req) => {
      const path = (req.url ?? "").split("?")[0];
      return path === "/health" || path === "/livez";
    },
    max: (req) => (isAuthRateLimitedRoute(req.method, req.url) ? 10 : 120),
    keyGenerator: (req) =>
      isAuthRateLimitedRoute(req.method, req.url) ? `${req.ip}:auth` : `${req.ip}:api`,
    errorResponseBuilder: (_req, context) =>
      new AppError(429, "RATE_LIMITED", `Rate limit exceeded, retry after ${context.after}`),
  });

  registerHealthRoutes(app, "gateway", {
    redis: deps.checkRedis,
  });

  app.register(async function proxyPlugin(scope) {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_req, payload, done) => {
      done(null, payload);
    });

    await scope.register(replyFrom, {
      undici: {
        headersTimeout: 300_000,
        bodyTimeout: 300_000,
      },
    });

    scope.all("/api/*", async (request, reply) => {
      const { path, rawTarget } = stripApiPrefix(request.url);
      const upstream = resolveUpstream(path, {
        accountUrl: deps.accountUrl,
        workspaceUrl: deps.workspaceUrl,
        intelligenceUrl: deps.intelligenceUrl,
      });

      if (!upstream) {
        throw new AppError(404, "NOT_FOUND", `Route ${request.method} ${path} not found`);
      }

      let verifiedUserId: string | undefined;
      if (!isPublicGatewayRoute(request.method, path)) {
        const auth = await verifyBearerToken(request.headers.authorization, deps.jwtSecret);
        verifiedUserId = auth.userId;
      }

      const targetUrl = `${upstream.baseUrl}${rawTarget}`;
      return reply.from(targetUrl, {
        ...(upstream.isChat ? { timeout: 300_000 } : {}),
        rewriteRequestHeaders: (req, headers) => {
          const next = { ...headers };
          delete next["x-user-id"];
          delete next.host;
          if (upstream.isChat) {
            delete next["accept-encoding"];
          }
          next["x-request-id"] = req.requestId;
          if (verifiedUserId) {
            next["x-user-id"] = verifiedUserId;
          }
          return next;
        },
        onError: (errReply, { error }) => {
          request.log.error({ err: error, targetUrl }, "Upstream request failed");
          const body: ErrorResponse = {
            status: 502,
            error: "UPSTREAM_UNAVAILABLE",
            message: "Upstream service unavailable",
          };
          errReply.code(502).send(body);
        },
      });
    });
  });

  return app;
}
