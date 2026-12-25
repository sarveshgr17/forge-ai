import { DomainError } from "@forge/shared";
import type { FastifyInstance } from "fastify";
import Stripe from "stripe";
import type { StripeBilling } from "./stripe.ts";

/**
 * Whose state to look at again. Nothing else in an event is used, because it may be old by
 * the time it arrives.
 */
function customerOf(event: Stripe.Event): string | undefined {
  if (event.type !== "checkout.session.completed" && !event.type.startsWith("customer.subscription.")) {
    return undefined;
  }
  const { customer } = event.data.object as { customer?: string | { id: string } | null };
  return typeof customer === "string" ? customer : customer?.id;
}

export async function registerStripeWebhook(
  app: FastifyInstance,
  { stripe, billing, secret }: { stripe: Stripe; billing: StripeBilling; secret: string },
): Promise<void> {
  // In a scope of its own, because the signature covers the exact bytes of the body.
  await app.register((scope, _options, done) => {
    scope.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, parsed) => {
      parsed(null, body);
    });

    scope.post("/api/billing/webhook", async (request) => {
      const signature = request.headers["stripe-signature"];
      let event: Stripe.Event;
      try {
        if (!Buffer.isBuffer(request.body) || typeof signature !== "string") {
          throw new DomainError("VALIDATION_FAILED", "Signed JSON required");
        }
        event = stripe.webhooks.constructEvent(request.body, signature, secret);
      } catch (cause) {
        if (cause instanceof DomainError) throw cause;
        throw new DomainError("VALIDATION_FAILED", "Invalid signature", { cause });
      }
      const customer = customerOf(event);
      if (customer) await billing.refresh(customer, new Date(event.created * 1000));
      return { received: true };
    });
    done();
  });
}
