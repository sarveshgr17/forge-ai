import { DomainError, type SubscriptionStatus, subscriptionStatusSchema } from "@forge/shared";
import Stripe from "stripe";
import type { Prisma, Subscription } from "../../generated/prisma/client.ts";
import type { PrismaClient } from "../../lib/prisma.ts";

export interface StripeConfig {
  secretKey: string;
  webhookSecret: string;
  proPriceId: string;
}

/** Everything that needs Stripe. There is none of this when STRIPE_DISABLED is set. */
export interface StripeBilling {
  /** The page where the user buys PRO, or ALREADY_SUBSCRIBED. */
  checkout: (userId: string) => Promise<string>;
  /** The page where the user changes or cancels a subscription. */
  portal: (userId: string) => Promise<string>;
  /** Copies a customer's state from Stripe, unless a newer event has done so. */
  refresh: (customerId: string, eventAt: Date) => Promise<void>;
}

/** Requests are made while a row is locked, so they must not take long. */
const REQUEST_TIMEOUT_MS = 8000;
/** Enough for two requests, and for waiting behind another transaction. */
const TRANSACTION = { maxWait: 10_000, timeout: 30_000 };
/** Deduplicates concurrent double-clicks without locking users out of a later retry. */
const CHECKOUT_IDEMPOTENCY_WINDOW_MS = 60_000;

/** No retries: a user can click again, and Stripe sends events again. */
export function createStripeClient({ secretKey }: StripeConfig): Stripe {
  return new Stripe(secretKey, {
    timeout: REQUEST_TIMEOUT_MS,
    maxNetworkRetries: 0,
    telemetry: false,
  });
}

const ENDED = new Set<SubscriptionStatus>(["CANCELED", "INCOMPLETE_EXPIRED"]);

const statusOf = ({ status }: Stripe.Subscription) =>
  subscriptionStatusSchema.parse(status.toUpperCase());

/** Paid ones first, then those that may still be paid, then those that are over. */
function rankOf(subscription: Stripe.Subscription): number {
  const status = statusOf(subscription);
  if (status === "ACTIVE" || status === "TRIALING") return 2;
  return ENDED.has(status) ? 0 : 1;
}

/** Stripe allows several per customer. We show the best one, and of those the newest. */
function pickCurrent(subscriptions: Stripe.Subscription[]): Stripe.Subscription | undefined {
  return subscriptions.toSorted((a, b) => rankOf(b) - rankOf(a) || b.created - a.created)[0];
}

function toRow(subscription: Stripe.Subscription | undefined, proPriceId: string) {
  if (!subscription) {
    return {
      plan: "FREE",
      status: "ACTIVE",
      stripeSubscriptionId: null,
      stripePriceId: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    } as const;
  }
  const status = statusOf(subscription);
  const [item] = subscription.items.data;
  const isPro = item?.price.id === proPriceId && !ENDED.has(status);
  return {
    plan: isPro ? "PRO" : "FREE",
    status,
    stripeSubscriptionId: subscription.id,
    stripePriceId: item?.price.id ?? null,
    currentPeriodEnd: item ? new Date(item.current_period_end * 1000) : null,
    // Newer subscriptions have a date instead of the flag.
    cancelAtPeriodEnd: subscription.cancel_at_period_end || subscription.cancel_at !== null,
  } as const;
}

/** The message of Stripe's error is for us, not for the user. */
async function ask<Result>(request: Promise<Result>): Promise<Result> {
  try {
    return await request;
  } catch (cause) {
    if (!(cause instanceof Stripe.errors.StripeError)) throw cause;
    throw new DomainError("SERVICE_UNAVAILABLE", "Billing is unavailable. Try again.", { cause });
  }
}

export function createStripeBilling({
  prisma,
  stripe,
  proPriceId,
  webOrigin,
}: {
  prisma: PrismaClient;
  stripe: Stripe;
  proPriceId: string;
  webOrigin: string;
}): StripeBilling {
  const page = `${webOrigin}/billing`;

  /**
   * The caller must have locked the row. Asking Stripe under the lock is what keeps an older
   * answer from being written after a newer one.
   */
  async function copyFromStripe(
    tx: Prisma.TransactionClient,
    { id, customer, eventAt }: { id: string; customer: string; eventAt?: Date },
  ): Promise<Subscription> {
    const { data } = await ask(stripe.subscriptions.list({ customer, status: "all", limit: 100 }));
    return tx.subscription.update({
      where: { id },
      data: {
        ...toRow(pickCurrent(data), proPriceId),
        ...(eventAt && { lastStripeEventAt: eventAt }),
      },
    });
  }

  return {
    async checkout(userId) {
      const customer = await prisma.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string; stripeCustomerId: string | null }[]>`
          SELECT "id", "stripeCustomerId" FROM "Subscription"
          WHERE "userId" = ${userId}::uuid FOR UPDATE`;
        if (!row) throw new Error(`User ${userId} has no subscription row`); // made at signup
        const { id, stripeCustomerId } = row;
        if (stripeCustomerId === null) {
          const { email } = await tx.user.findUniqueOrThrow({ where: { id: userId } });
          // The key returns the same customer if we fail before we have stored it.
          const created = await ask(
            stripe.customers.create(
              { email, metadata: { userId } },
              { idempotencyKey: `forge-customer-${userId}` },
            ),
          );
          await tx.subscription.update({ where: { id }, data: { stripeCustomerId: created.id } });
          return created.id;
        }
        // Not our own copy, which is behind until the event of a purchase arrives.
        const current = await copyFromStripe(tx, { id, customer: stripeCustomerId });
        return current.stripeSubscriptionId === null || ENDED.has(current.status)
          ? stripeCustomerId
          : undefined;
      }, TRANSACTION);
      // Outside, so that what was copied is kept.
      if (customer === undefined) {
        throw new DomainError("ALREADY_SUBSCRIBED", "You already have a subscription");
      }

      const idempotencyKey = `forge-checkout-${userId}-${String(Math.floor(Date.now() / CHECKOUT_IDEMPOTENCY_WINDOW_MS))}`;
      const { url } = await ask(
        stripe.checkout.sessions.create(
          {
            mode: "subscription",
            customer,
            line_items: [{ price: proPriceId, quantity: 1 }],
            success_url: `${page}?checkout=success`,
            cancel_url: page,
          },
          { idempotencyKey },
        ),
      );
      if (url === null) throw new Error("Stripe returned a checkout without a URL");
      return url;
    },

    async portal(userId) {
      const row = await prisma.subscription.findUnique({ where: { userId } });
      if (!row?.stripeCustomerId) {
        throw new DomainError("NOT_FOUND", "You have no subscription to manage");
      }
      const { url } = await ask(
        stripe.billingPortal.sessions.create({ customer: row.stripeCustomerId, return_url: page }),
      );
      return url;
    },

    async refresh(customer, eventAt) {
      await prisma.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Subscription" WHERE "stripeCustomerId" = ${customer} FOR UPDATE`;
        if (!row) return; // a customer of something else on the same Stripe account
        const { id } = row;
        const { lastStripeEventAt } = await tx.subscription.findUniqueOrThrow({ where: { id } });
        // What we copied after the newer event included this one already. Stripe's times are
        // in seconds, so an event with the same time may still be news.
        if (lastStripeEventAt && eventAt < lastStripeEventAt) return;
        await copyFromStripe(tx, { id, customer, eventAt });
      }, TRANSACTION);
    },
  };
}
