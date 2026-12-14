import { Redis } from "ioredis";
import { loadPreviewProxyEnv } from "./env.js";
import { createServer } from "./server.js";

const env = loadPreviewProxyEnv();

const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
});
redis.on("error", () => {});

const server = createServer({
  checkRedis: async () => (await redis.ping()) === "PONG",
});

const shutdown = async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await redis.quit().catch(() => redis.disconnect());
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

server.listen(env.PORT, "0.0.0.0", () => {
  console.log(JSON.stringify({ level: "info", service: "preview-proxy", port: env.PORT, msg: "listening" }));
});
