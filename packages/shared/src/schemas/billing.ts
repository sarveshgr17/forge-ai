import { z } from "zod";

export const planSchema = z.enum(["FREE", "PRO"]);
export type Plan = z.infer<typeof planSchema>;

export const subscriptionStatusSchema = z.enum([
  "ACTIVE",
  "TRIALING",
  "PAST_DUE",
  "UNPAID",
  "PAUSED",
  "INCOMPLETE",
  "INCOMPLETE_EXPIRED",
  "CANCELED",
]);
export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>;

export const subscriptionSchema = z.object({
  plan: planSchema,
  status: subscriptionStatusSchema,
  currentPeriodEnd: z.iso.datetime().nullable(),
  cancelAtPeriodEnd: z.boolean(),
});
export type Subscription = z.infer<typeof subscriptionSchema>;

/** Token usage for the current UTC day. */
export const dailyUsageSchema = z.object({
  usedTokens: z.int().nonnegative(),
  limitTokens: z.int().positive(),
});
export type DailyUsage = z.infer<typeof dailyUsageSchema>;
