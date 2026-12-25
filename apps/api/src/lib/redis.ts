import { Redis } from "ioredis";

/** For request handling: fails quickly instead of queueing while Redis is down. */
export function createRedis(url: string): Redis {
  return new Redis(url, { connectTimeout: 2000, maxRetriesPerRequest: 1 });
}
