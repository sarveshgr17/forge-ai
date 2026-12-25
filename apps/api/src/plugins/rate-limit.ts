import rateLimit from "@fastify/rate-limit";
import { DomainError } from "@forge/shared";
import type { FastifyInstance } from "fastify";

/** Limits are opt-in per route, through `config.rateLimit`. Counters live in Redis. */
export async function registerRateLimit(app: FastifyInstance): Promise<void> {
  await app.register(rateLimit, {
    global: false,
    redis: app.redis,
    nameSpace: "forge:rate-limit:",
    errorResponseBuilder: (_request, { after }) =>
      new DomainError("RATE_LIMITED", `Too many requests. Try again in ${after}.`),
  });
}

/** 10 requests a minute per IP, counted separately for each route. */
export const AUTH_RATE_LIMIT = { max: 10, timeWindow: 60_000 };
