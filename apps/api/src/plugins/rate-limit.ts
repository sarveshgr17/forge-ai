import rateLimit, { type RateLimitOptions } from "@fastify/rate-limit";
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

/**
 * 10 requests a minute per user. Adding a member reveals whether an email has an account,
 * so this limits how fast addresses can be tried. Runs once `userId` is known.
 */
export const MEMBER_LOOKUP_RATE_LIMIT: RateLimitOptions = {
  max: 10,
  timeWindow: 60_000,
  hook: "preHandler",
  keyGenerator: (request) => request.userId,
};
