import { Redis } from "ioredis";
import { pino } from "pino";
import { loadConfig } from "./config.ts";
import { createProxyServer } from "./server.ts";

const config = loadConfig(process.env);
const log = pino({ level: config.logLevel });

// Fails quickly, so that requests get an answer while Redis is down.
const redis = new Redis(config.redisUrl, { connectTimeout: 2000, maxRetriesPerRequest: 1 });
redis.on("error", (error) => { log.error({ err: error }, "Redis connection error"); });

const { server, close } = createProxyServer({ config, redis, log });
server.listen(config.port, config.host, () => {
  log.info({ host: config.host, port: config.port }, "Listening");
});

function shutDown(signal: NodeJS.Signals): void {
  log.info({ signal }, "Shutting down");
  close()
    .catch((error: unknown) => {
      log.error({ err: error }, "Shutdown failed");
      process.exitCode = 1;
    })
    .finally(() => { redis.disconnect(); });
}
process.once("SIGTERM", shutDown);
process.once("SIGINT", shutDown);
