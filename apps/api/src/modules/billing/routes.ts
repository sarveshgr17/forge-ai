import { type Billing, type BillingRedirect, DomainError } from "@forge/shared";
import type { FastifyInstance } from "fastify";
import type Stripe from "stripe";
import { BILLING_RATE_LIMIT } from "../../plugins/rate-limit.ts";
import { dailyThinkLimit, dailyTokenLimit } from "./plans.ts";
import { usedThinks, usedTokens } from "./quota.ts";
import { createStripeBilling, createStripeClient, type StripeConfig } from "./stripe.ts";
import { registerStripeWebhook } from "./webhook.ts";

/** Billing belongs to a user, not to a project: every route is about the caller only. */
export async function registerBillingRoutes(
  app: FastifyInstance,
  {
    config,
    webOrigin,
    client,
  }: {
    /** Null when payments are switched off. */
    config: StripeConfig | null;
    webOrigin: string;
    client?: Stripe | undefined;
  },
): Promise<void> {
  const { prisma } = app;

  app.get("/api/billing", { onRequest: app.authenticate }, async ({ userId }) => {
    const today = { userId, usageDate: new Date() };
    const [row, used, thinks] = await Promise.all([
      prisma.subscription.findUnique({ where: { userId } }),
      usedTokens(prisma, today),
      usedThinks(prisma, today),
    ]);
    return {
      isEnabled: config !== null,
      subscription: {
        plan: row?.plan ?? "FREE",
        status: row?.status ?? "ACTIVE",
        currentPeriodEnd: row?.currentPeriodEnd?.toISOString() ?? null,
        cancelAtPeriodEnd: row?.cancelAtPeriodEnd ?? false,
      },
      usage: {
        usedTokens: used,
        limitTokens: dailyTokenLimit(row),
        think: { used: thinks, limit: dailyThinkLimit(row) },
      },
    } satisfies Billing;
  });

  const signedIn = { onRequest: app.authenticate, config: { rateLimit: BILLING_RATE_LIMIT } };

  if (!config) {
    const refuse = () => {
      throw new DomainError("SERVICE_UNAVAILABLE", "Billing is switched off here");
    };
    app.post("/api/billing/checkout", signedIn, refuse);
    app.post("/api/billing/portal", signedIn, refuse);
    app.post("/api/billing/webhook", refuse);
    return;
  }

  const stripe = client ?? createStripeClient(config);
  const { proPriceId, webhookSecret: secret } = config;
  const billing = createStripeBilling({ prisma, stripe, proPriceId, webOrigin });

  app.post("/api/billing/checkout", signedIn, async ({ userId }): Promise<BillingRedirect> => ({
    url: await billing.checkout(userId),
  }));
  app.post("/api/billing/portal", signedIn, async ({ userId }): Promise<BillingRedirect> => ({
    url: await billing.portal(userId),
  }));
  await registerStripeWebhook(app, { stripe, billing, secret });
}
