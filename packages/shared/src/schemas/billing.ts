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
  /** Messages that think. There is no limit if it is null. */
  think: z
    .object({ used: z.int().nonnegative(), limit: z.int().nonnegative().nullable() })
    .optional(),
});
export type DailyUsage = z.infer<typeof dailyUsageSchema>;

/** The billing page. */
export const billingSchema = z.object({
  /** False when payments are switched off. The plan then cannot be changed. */
  isEnabled: z.boolean(),
  subscription: subscriptionSchema,
  usage: dailyUsageSchema,
});
export type Billing = z.infer<typeof billingSchema>;

/** A page of Stripe's to send the user to. */
export const billingRedirectSchema = z.object({ url: z.url() });
export type BillingRedirect = z.infer<typeof billingRedirectSchema>;
