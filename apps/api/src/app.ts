import cookie from "@fastify/cookie";
import { DomainError } from "@forge/shared";
import Fastify, { type FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type Stripe from "stripe";
import type { Config } from "./config.ts";
import { registerDrain } from "./lib/drain.ts";
import { createJobs, type Jobs } from "./lib/jobs.ts";
import { createPrisma, type PrismaClient } from "./lib/prisma.ts";
import { createRedis } from "./lib/redis.ts";
import { type BlobStore, createBlobStore } from "./lib/s3.ts";
import { createSignals, type Signals } from "./lib/signals.ts";
import { type ChatModel, createChatModel } from "./modules/ai/model.ts";
import { registerChatRoutes } from "./modules/ai/routes.ts";
import { registerAuthRoutes } from "./modules/auth/routes.ts";
import { registerBillingRoutes } from "./modules/billing/routes.ts";
import { startSweep } from "./modules/billing/sweep.ts";
import { registerFileRoutes } from "./modules/files/routes.ts";
import { registerHealthRoutes } from "./modules/health/routes.ts";
import { type Checks, createChecks } from "./modules/projects/checks.ts";
import { registerDeployRoutes } from "./modules/projects/deploy.ts";
import { registerPreviewTicketRoute } from "./modules/projects/preview-ticket.ts";
import { registerProjectRoutes } from "./modules/projects/routes.ts";
import { createSandboxes, type Sandboxes } from "./modules/projects/sandboxes.ts";
import { registerSnapshotRoutes } from "./modules/snapshots/routes.ts";
import { registerAuth } from "./plugins/auth.ts";
import { handleError, registerErrors } from "./plugins/errors.ts";
import { registerRequestMetrics } from "./plugins/metrics.ts";
import { registerOriginCheck } from "./plugins/origin-check.ts";
import { registerPathGuard } from "./plugins/path-guard.ts";
import { registerProjectAccess } from "./plugins/project-access.ts";
import { registerRateLimit } from "./plugins/rate-limit.ts";
import { registerTracing } from "./plugins/tracing.ts";
import { createMetrics, type Metrics } from "./telemetry.ts";

declare module "fastify" {
  interface FastifyInstance {
    prisma: PrismaClient;
    redis: Redis;
    blobs: BlobStore;
    jobs: Jobs;
    signals: Signals;
    metrics: Metrics;
    sandboxes: Sandboxes;
    checks: Checks;
  }
}

/**
 * Builds the API without listening. Closing the app closes its connections. Tests pass a fake
 * `model` or `stripe`; otherwise they come from the configuration.
 */
export async function buildApp(
  config: Config,
  {
    model = createChatModel(config.ai),
    stripe,
  }: { model?: ChatModel | undefined; stripe?: Stripe | undefined } = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: config.trustProxy,
    // URLs the router cannot decode never reach the hooks below.
    frameworkErrors: (error, request, reply) => {
      handleError(new DomainError("INVALID_PATH", "Invalid path", { cause: error }), request, reply);
    },
  });

  registerDrain(app, config.drainTimeoutMs);

  const onError = (error: Error) => { app.log.error({ err: error }, "Redis connection error"); };
  const redis = createRedis(config.redisUrl);
  redis.on("error", onError);
  app.decorate("prisma", createPrisma(config.databaseUrl, config.databasePoolSize));
  app.decorate("redis", redis);
  app.decorate("blobs", createBlobStore(config.s3));
  app.decorate("jobs", createJobs(redis, config.queuePrefix, onError));
  app.decorate("signals", createSignals(redis, onError));
  app.decorate("metrics", createMetrics(app.prisma));
  app.decorate("sandboxes", createSandboxes(app, config.sandbox));
  app.decorate("checks", createChecks(app, config.queuePrefix));
  app.addHook("onClose", async () => {
    await app.jobs.close();
    app.signals.close();
    app.blobs.close();
    redis.disconnect();
    await app.prisma.$disconnect();
  });

  registerErrors(app);
  registerPathGuard(app); // first hook: runs before everything below
  registerTracing(app, { trustCaller: false });
  registerRequestMetrics(app, app.metrics);
  registerOriginCheck(app, config.webOrigin);
  await app.register(cookie);
  await registerRateLimit(app);
  registerAuth(app, config.jwt);
  registerProjectAccess(app); // before any project route, so that it sees them all

  registerHealthRoutes(app);
  await registerAuthRoutes(app, config.jwt);
  await registerProjectRoutes(app);
  registerDeployRoutes(app);
  registerPreviewTicketRoute(app, config.preview);
  registerFileRoutes(app);
  registerSnapshotRoutes(app);
  registerChatRoutes(app, model, config.checkTimeoutMs);
  const { stripe: stripeConfig, webOrigin } = config;
  await registerBillingRoutes(app, { config: stripeConfig, webOrigin, client: stripe });
  startSweep(app);
  return app;
}
