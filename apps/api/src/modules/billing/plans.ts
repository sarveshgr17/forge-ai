import type { Plan, SubscriptionStatus } from "@forge/shared";

/** Prompt, completion and thinking tokens per UTC day. */
export const DAILY_TOKEN_LIMIT: Readonly<Record<Plan, number>> = {
  FREE: 1_000_000,
  PRO: 10_000_000,
};

/** Messages that think, per UTC day. Null means that only the tokens limit them. */
export const DAILY_THINK_LIMIT: Readonly<Record<Plan, number | null>> = { FREE: 3, PRO: null };

type Subscribed = { plan: Plan; status: SubscriptionStatus } | null;

/** A paid plan counts only while it is in good standing. */
function currentPlan(subscription: Subscribed): Plan {
  const isCurrent = subscription?.status === "ACTIVE" || subscription?.status === "TRIALING";
  return isCurrent ? subscription.plan : "FREE";
}

export const dailyTokenLimit = (subscription: Subscribed): number =>
  DAILY_TOKEN_LIMIT[currentPlan(subscription)];

export const dailyThinkLimit = (subscription: Subscribed): number | null =>
  DAILY_THINK_LIMIT[currentPlan(subscription)];
