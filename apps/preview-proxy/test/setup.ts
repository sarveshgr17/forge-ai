import { Redis } from "ioredis";

export async function setup(): Promise<void> {
  const url = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
  const redis = new Redis(url, { lazyConnect: true, retryStrategy: () => null });
  redis.on("error", () => undefined); // reported below
  try {
    await redis.connect();
    await redis.ping();
  } catch (cause) {
    throw new Error("Redis is not reachable. Run: docker compose up -d --wait", { cause });
  } finally {
    redis.disconnect();
  }
}
