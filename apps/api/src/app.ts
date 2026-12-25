import cookie from "@fastify/cookie";
import { DomainError } from "@forge/shared";
import Fastify, { type FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type { Config } from "./config.ts";
import { createPrisma, type PrismaClient } from "./lib/prisma.ts";
import { createRedis } from "./lib/redis.ts";
import { registerAuthRoutes } from "./modules/auth/routes.ts";
import { registerHealthRoutes } from "./modules/health/routes.ts";
import { registerAuth } from "./plugins/auth.ts";
import { handleError, registerErrors } from "./plugins/errors.ts";
import { registerOriginCheck } from "./plugins/origin-check.ts";
import { registerPathGuard } from "./plugins/path-guard.ts";
import { registerRateLimit } from "./plugins/rate-limit.ts";

declare module "fastify" {
  interface FastifyInstance {
    prisma: PrismaClient;
    redis: Redis;
  }
}

/** Builds the API without listening. Closing the app closes its connections. */
export async function buildApp(config: Config): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: config.trustProxy,
    // URLs the router cannot decode never reach the hooks below.
    frameworkErrors: (error, request, reply) => {
      handleError(new DomainError("INVALID_PATH", "Invalid path", { cause: error }), request, reply);
    },
  });

  const redis = createRedis(config.redisUrl);
  redis.on("error", (error) => { app.log.error({ err: error }, "Redis connection error"); });
  app.decorate("prisma", createPrisma(config.databaseUrl));
  app.decorate("redis", redis);
  app.addHook("onClose", async () => {
    redis.disconnect();
    await app.prisma.$disconnect();
  });

  registerErrors(app);
  registerPathGuard(app); // first hook: runs before everything below
  registerOriginCheck(app, config.webOrigin);
  await app.register(cookie);
  await registerRateLimit(app);
  registerAuth(app, config.jwt);

  registerHealthRoutes(app);
  await registerAuthRoutes(app, config.jwt);
  return app;
}
