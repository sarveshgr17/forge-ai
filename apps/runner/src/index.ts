import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Redis } from "ioredis";
import { pino } from "pino";
import { createInternalApi } from "./api.ts";
import { loadConfig } from "./config.ts";
import { createProvider } from "./providers/index.ts";
import { createRoutes } from "./routes.ts";
import { startRunner } from "./worker.ts";

/** For the health check in docker-compose.yml. */
const READY_FILE = join(tmpdir(), "runner-ready");
rmSync(READY_FILE, { force: true });

const config = loadConfig(process.env);
const log = pino({ level: config.logLevel });

const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
redis.on("error", (error) => { log.error({ err: error }, "Redis connection error"); });

const runner = await startRunner({
  api: createInternalApi(config.api),
  provider: createProvider(config.provider),
  routes: createRoutes(redis),
  log,
  redis,
  queuePrefix: config.queuePrefix,
  concurrency: config.concurrency,
});
writeFileSync(READY_FILE, "");
log.info({ provider: config.provider.kind }, "Waiting for jobs");

function shutDown(signal: NodeJS.Signals): void {
  log.info({ signal }, "Shutting down");
  // If this takes too long and we are killed, another runner starts the deploys again.
  runner
    .close()
    .catch((error: unknown) => {
      log.error({ err: error }, "Shutdown failed");
      process.exitCode = 1;
    })
    .finally(() => { redis.disconnect(); });
}
process.once("SIGTERM", shutDown);
process.once("SIGINT", shutDown);
