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
 * Each page load is a refresh, and an office can share one address. Nothing can be guessed here:
 * a refresh token is a long random value.
 */
export const REFRESH_RATE_LIMIT = { max: 120, timeWindow: 60_000 };

/** 10 requests a minute per user, separately for each route. Runs once `userId` is known. */
const PER_USER: RateLimitOptions = {
  max: 10,
  timeWindow: 60_000,
  hook: "preHandler",
  keyGenerator: (request) => request.userId,
};

/**
 * Adding a member reveals whether an email has an account, so this limits how fast addresses
 * can be tried.
 */
export const MEMBER_LOOKUP_RATE_LIMIT = PER_USER;

/** One count for all of the user's projects. */
export const CHAT_RATE_LIMIT = PER_USER;

/** Checkout and portal, each of which makes something at Stripe. */
export const BILLING_RATE_LIMIT = PER_USER;
