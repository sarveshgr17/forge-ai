import {
  AppError,
  InternalPlanResponseSchema,
  InternalUserSchema,
  InternalUsersBatchResponseSchema,
  type InternalPlanResponse,
  type InternalUser,
} from "@forge/common";
import type { Redis } from "ioredis";

const INTERNAL_TIMEOUT_MS = 5000;
const PLAN_CACHE_TTL_SECONDS = 300;

async function fetchWithRetry(url: string, requestId: string): Promise<Response> {
  const doFetch = () =>
    fetch(url, {
      headers: { "x-request-id": requestId },
      signal: AbortSignal.timeout(INTERNAL_TIMEOUT_MS),
    });

  try {
    return await doFetch();
  } catch {
    try {
      return await doFetch();
    } catch {
      throw new AppError(502, "UPSTREAM_UNAVAILABLE", "Account service unavailable");
    }
  }
}

export interface AccountClient {
  getPlan(userId: number, requestId: string): Promise<InternalPlanResponse>;
  lookupByEmail(email: string, requestId: string): Promise<InternalUser>;
  getUsersByIds(ids: number[], requestId: string): Promise<InternalUser[]>;
}

export function createAccountClient(accountUrl: string, redis: Redis): AccountClient {
  const baseUrl = accountUrl.replace(/\/$/, "");

  return {
    async getPlan(userId, requestId) {
      const cacheKey = `plan:${userId}`;
      try {
        const cached = await redis.get(cacheKey);
        if (cached) {
          const parsed = InternalPlanResponseSchema.safeParse(JSON.parse(cached));
          if (parsed.success) {
            return parsed.data;
          }
        }
      } catch {
        // Ignore cache read failures and fall through to account service
      }

      const res = await fetchWithRetry(`${baseUrl}/internal/users/${userId}/plan`, requestId);
      if (res.status === 404) {
        throw new AppError(404, "USER_NOT_FOUND", `User ${userId} not found`);
      }
      if (!res.ok) {
        throw new AppError(502, "UPSTREAM_UNAVAILABLE", "Account service unavailable");
      }

      const plan = InternalPlanResponseSchema.parse(await res.json());
      try {
        await redis.set(cacheKey, JSON.stringify(plan), "EX", PLAN_CACHE_TTL_SECONDS);
      } catch {
        // Non-fatal cache write failure
      }
      return plan;
    },

    async lookupByEmail(email, requestId) {
      const res = await fetchWithRetry(
        `${baseUrl}/internal/users/lookup?email=${encodeURIComponent(email)}`,
        requestId,
      );
      if (res.status === 404) {
        throw new AppError(404, "USER_NOT_FOUND", `User ${email} not found`);
      }
      if (!res.ok) {
        throw new AppError(502, "UPSTREAM_UNAVAILABLE", "Account service unavailable");
      }

      return InternalUserSchema.parse(await res.json());
    },

    async getUsersByIds(ids, requestId) {
      const uniqueIds = [...new Set(ids)];
      if (uniqueIds.length === 0) return [];

      const results: InternalUser[] = [];
      for (let i = 0; i < uniqueIds.length; i += 100) {
        const chunk = uniqueIds.slice(i, i + 100);
        const res = await fetchWithRetry(
          `${baseUrl}/internal/users?ids=${chunk.join(",")}`,
          requestId,
        );
        if (!res.ok) {
          throw new AppError(502, "UPSTREAM_UNAVAILABLE", "Account service unavailable");
        }
        const batch = InternalUsersBatchResponseSchema.parse(await res.json());
        results.push(...batch);
      }
      return results;
    },
  };
}
