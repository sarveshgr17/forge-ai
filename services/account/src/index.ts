import { Pool } from "pg";
import { buildApp } from "./app.js";
import { loadAccountEnv } from "./env.js";

const env = loadAccountEnv();

const pool = new Pool({
  connectionString: env.DATABASE_URL,
  connectionTimeoutMillis: 2000,
});
pool.on("error", () => {});

const app = buildApp({
  logLevel: env.LOG_LEVEL,
  checkPostgres: async () => {
    await pool.query("SELECT 1");
    return true;
  },
});

const shutdown = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: env.PORT, host: "0.0.0.0" });
