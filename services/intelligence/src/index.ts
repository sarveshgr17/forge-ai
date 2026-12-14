import { Redis } from "ioredis";
import { Pool } from "pg";
import { buildApp } from "./app.js";
import { loadIntelligenceEnv } from "./env.js";

const env = loadIntelligenceEnv();

const pool = new Pool({
  connectionString: env.DATABASE_URL,
  connectionTimeoutMillis: 2000,
});
pool.on("error", () => {});

const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
});
redis.on("error", () => {});

const app = buildApp({
  logLevel: env.LOG_LEVEL,
  checkPostgres: async () => {
    await pool.query("SELECT 1");
    return true;
  },
  checkRedis: async () => (await redis.ping()) === "PONG",
});

const shutdown = async () => {
  await app.close();
  await pool.end();
  await redis.quit().catch(() => redis.disconnect());
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: env.PORT, host: "0.0.0.0" });
