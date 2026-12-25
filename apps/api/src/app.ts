import cookie from "@fastify/cookie";
import { DomainError } from "@forge/shared";
import Fastify, { type FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type { Config } from "./config.ts";
import { createPrisma, type PrismaClient } from "./lib/prisma.ts";
import { createRedis } from "./lib/redis.ts";
import { type BlobStore, createBlobStore } from "./lib/s3.ts";
import { type ChatModel, createChatModel } from "./modules/ai/model.ts";
import { registerChatRoutes } from "./modules/ai/routes.ts";
import { registerAuthRoutes } from "./modules/auth/routes.ts";
import { startSweep } from "./modules/billing/sweep.ts";
import { registerFileRoutes } from "./modules/files/routes.ts";
import { registerHealthRoutes } from "./modules/health/routes.ts";
import { registerProjectRoutes } from "./modules/projects/routes.ts";
import { registerSnapshotRoutes } from "./modules/snapshots/routes.ts";
import { registerAuth } from "./plugins/auth.ts";
import { handleError, registerErrors } from "./plugins/errors.ts";
import { registerOriginCheck } from "./plugins/origin-check.ts";
import { registerPathGuard } from "./plugins/path-guard.ts";
import { registerProjectAccess } from "./plugins/project-access.ts";
import { registerRateLimit } from "./plugins/rate-limit.ts";

declare module "fastify" {
  interface FastifyInstance {
    prisma: PrismaClient;
    redis: Redis;
    blobs: BlobStore;
  }
}

/**
 * Builds the API without listening. Closing the app closes its connections. Tests pass a fake
 * `model`; otherwise it comes from the configuration.
 */
export async function buildApp(
  config: Config,
  { model = createChatModel(config.ai) }: { model?: ChatModel | undefined } = {},
): Promise<FastifyInstance> {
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
  app.decorate("blobs", createBlobStore(config.s3));
  app.addHook("onClose", async () => {
    app.blobs.close();
    redis.disconnect();
    await app.prisma.$disconnect();
  });

  registerErrors(app);
  registerPathGuard(app); // first hook: runs before everything below
  registerOriginCheck(app, config.webOrigin);
  await app.register(cookie);
  await registerRateLimit(app);
  registerAuth(app, config.jwt);
  registerProjectAccess(app); // before any project route, so that it sees them all

  registerHealthRoutes(app);
  await registerAuthRoutes(app, config.jwt);
  await registerProjectRoutes(app);
  registerFileRoutes(app);
  registerSnapshotRoutes(app);
  registerChatRoutes(app, model);
  startSweep(app);
  return app;
}
