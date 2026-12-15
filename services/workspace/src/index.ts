import { HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { Redis } from "ioredis";
import { Pool } from "pg";
import { buildApp } from "./app.js";
import { createDb, runMigrations } from "./db/index.js";
import { loadWorkspaceEnv } from "./env.js";

const env = loadWorkspaceEnv();

const pool = new Pool({
  connectionString: env.DATABASE_URL,
  connectionTimeoutMillis: 2000,
});
pool.on("error", () => {});

await runMigrations(pool);
const db = createDb(pool);

const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
});
redis.on("error", () => {});

const s3 = new S3Client({
  endpoint: env.S3_ENDPOINT,
  region: "us-east-1",
  forcePathStyle: true,
  credentials: {
    accessKeyId: env.S3_ACCESS_KEY,
    secretAccessKey: env.S3_SECRET_KEY,
  },
});

const app = buildApp({
  logLevel: env.LOG_LEVEL,
  db,
  redis,
  s3,
  s3Bucket: env.S3_BUCKET,
  accountUrl: env.ACCOUNT_URL,
  checkPostgres: async () => {
    await pool.query("SELECT 1");
    return true;
  },
  checkRedis: async () => (await redis.ping()) === "PONG",
  checkMinio: async () => {
    await s3.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }));
    return true;
  },
});

const shutdown = async () => {
  await app.close();
  await pool.end();
  await redis.quit().catch(() => redis.disconnect());
  s3.destroy();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: env.PORT, host: "0.0.0.0" });
