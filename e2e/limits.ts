import { Redis } from "ioredis";
import { beforeEach } from "vitest";
import { services } from "../tests/infra/config.ts";

// All tests share one address, and so the 10 sign-ups and refreshes a minute that it may make.
beforeEach(async () => {
  const redis = new Redis(services.redisUrl);
  try {
    const counts = await redis.keys("forge:rate-limit:POST/api/auth/*");
    if (counts.length > 0) await redis.del(counts);
  } finally {
    redis.disconnect();
  }
});
