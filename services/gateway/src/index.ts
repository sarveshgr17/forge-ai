import { Redis } from "ioredis";
import { buildApp } from "./app.js";
import { loadGatewayEnv } from "./env.js";

const env = loadGatewayEnv();

const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
});
redis.on("error", () => {});

const app = buildApp({
  logLevel: env.LOG_LEVEL,
  redis,
  jwtSecret: env.JWT_SECRET,
  accountUrl: env.ACCOUNT_URL,
  workspaceUrl: env.WORKSPACE_URL,
  intelligenceUrl: env.INTELLIGENCE_URL,
  webOrigin: env.WEB_ORIGIN,
  checkRedis: async () => (await redis.ping()) === "PONG",
});

const shutdown = async () => {
  await app.close();
  await redis.quit().catch(() => redis.disconnect());
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: env.PORT, host: "0.0.0.0" });
