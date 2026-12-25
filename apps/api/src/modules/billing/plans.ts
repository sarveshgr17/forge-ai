import type { Plan, SubscriptionStatus } from "@forge/shared";

/** Prompt, completion and thinking tokens per UTC day. */
export const DAILY_TOKEN_LIMIT: Readonly<Record<Plan, number>> = {
  FREE: 1_000_000,
  PRO: 10_000_000,
};

/** A paid plan counts only while it is in good standing. */
export function dailyTokenLimit(
  subscription: { plan: Plan; status: SubscriptionStatus } | null,
): number {
  const isCurrent = subscription?.status === "ACTIVE" || subscription?.status === "TRIALING";
  return DAILY_TOKEN_LIMIT[isCurrent ? subscription.plan : "FREE"];
}
