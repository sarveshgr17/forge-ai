import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type Billing, billingSchema } from "@forge/shared";
import type { FastifyInstance } from "fastify";
import Stripe from "stripe";
import { onTestFinished } from "vitest";
import { buildApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { type Actor, createActor, testEnv } from "../helpers.ts";

const WEBHOOK_SECRET = "whsec_test";
export const PRO_PRICE = "price_pro";

export const stripeConfig = loadConfig({
  ...testEnv,
  STRIPE_DISABLED: "false",
  STRIPE_SECRET_KEY: "sk_test_fake",
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  STRIPE_PRO_PRICE_ID: PRO_PRICE,
});

export interface FakeSubscription {
  id: string;
  customer: string;
  status: string;
  created: number;
  price?: string;
  periodEnd?: number;
  cancelAtPeriodEnd?: boolean;
  cancelAt?: number;
}

const toStripe = (subscription: FakeSubscription) => ({
  id: subscription.id,
  object: "subscription",
  customer: subscription.customer,
  status: subscription.status,
  created: subscription.created,
  cancel_at_period_end: subscription.cancelAtPeriodEnd ?? false,
  cancel_at: subscription.cancelAt ?? null,
  items: {
    object: "list",
    data: [
      {
        id: `si_${subscription.id}`,
        price: { id: subscription.price ?? PRO_PRICE },
        current_period_end: subscription.periodEnd ?? 4_000_000_000,
      },
    ],
  },
});

let lastId = 0;
export const newId = (prefix: string) =>
  `${prefix}_${String(Date.now())}${String(process.pid)}${String(++lastId)}`;

/** Stripe's API as far as we use it, for the real SDK to talk to. */
async function startFakeStripe() {
  const requests: { route: string; params: URLSearchParams; idempotencyKey?: string }[] = [];
  const subscriptions = new Map<string, FakeSubscription>();
  const customers = new Map<string, string>(); // by idempotency key
  const fake = {
    requests,
    subscriptions,
    customers,
    isDown: false,
    /** Runs after an answer has been made up, and before it is sent. */
    beforeAnswer: () => Promise.resolve(),
  };

  function answer(route: string, params: URLSearchParams, key: string): [number, object] {
    if (fake.isDown) return [500, { error: { type: "api_error", message: "Down" } }];
    switch (route) {
      case "POST /v1/customers": {
        const id = customers.get(key) ?? newId("cus");
        customers.set(key, id);
        return [200, { id, object: "customer" }];
      }
      case "GET /v1/subscriptions": {
        const data = [...subscriptions.values()]
          .filter(({ customer }) => customer === params.get("customer"))
          .filter(({ status }) => params.get("status") === "all" || status !== "canceled")
          .sort((a, b) => b.created - a.created)
          .map(toStripe);
        return [200, { object: "list", data, has_more: false }];
      }
      case "POST /v1/checkout/sessions":
        return [200, { id: newId("cs"), object: "checkout.session", url: "https://checkout.stripe.test/pay" }];
      case "POST /v1/billing_portal/sessions":
        return [200, { id: newId("bps"), object: "billing_portal.session", url: "https://billing.stripe.test/p" }];
      default:
        return [404, { error: { type: "invalid_request_error", message: route } }];
    }
  }

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "", "http://stripe.test");
      let body = "";
      for await (const chunk of request) body += String(chunk);
      const params = request.method === "GET" ? url.searchParams : new URLSearchParams(body);
      const route = `${String(request.method)} ${url.pathname}`;
      const idempotencyKey = request.headers["idempotency-key"];
      requests.push({
        route,
        params,
        ...(typeof idempotencyKey === "string" && { idempotencyKey }),
      });
      const [status, json] = answer(route, params, String(request.headers["idempotency-key"]));
      await fake.beforeAnswer();
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    })();
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  onTestFinished(() => { server.close(); });
  const client = new Stripe("sk_test_fake", {
    host: "127.0.0.1",
    port: (server.address() as AddressInfo).port,
    protocol: "http",
    maxNetworkRetries: 0,
  });
  return { fake, client };
}

export async function billingOf(actor: Actor): Promise<Billing> {
  return billingSchema.parse((await actor.send("GET", "/api/billing")).json());
}

export interface EventOptions {
  type?: string;
  created?: number;
  id?: string;
  customer: string;
  /** Extra fields of the object, which the API must not rely on. */
  object?: object;
}

export function signedEvent(
  { type = "customer.subscription.updated", created, id = newId("evt"), customer, object }: EventOptions,
  { secret = WEBHOOK_SECRET, timestamp }: { secret?: string; timestamp?: number } = {},
) {
  const payload = JSON.stringify({
    id,
    object: "event",
    type,
    created: created ?? Math.floor(Date.now() / 1000),
    data: { object: { customer, ...object } },
  });
  const signature = new Stripe("sk_test_fake").webhooks.generateTestHeaderString({
    payload,
    secret,
    ...(timestamp !== undefined && { timestamp }),
  });
  return { payload, signature };
}

export const postWebhook = (app: FastifyInstance, payload: string, signature?: string) =>
  app.inject({
    method: "POST",
    url: "/api/billing/webhook",
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...(signature !== undefined && { "stripe-signature": signature }),
    },
    payload,
  });

/** An API that talks to a fake Stripe, and a user of it. */
export async function startBilling() {
  const { fake, client } = await startFakeStripe();
  const app = await buildApp(stripeConfig, { stripe: client });
  onTestFinished(() => app.close());
  await app.ready();
  const ada = await createActor(app);
  const row = (userId = ada.userId) =>
    app.prisma.subscription.findUniqueOrThrow({ where: { userId } });

  return {
    app,
    ada,
    fake,
    row,
    routes: () => fake.requests.map(({ route }) => route),
    /** Gives a user a customer, as a first checkout does. */
    becomeCustomer: async ({ userId }: Actor = ada) => {
      const stripeCustomerId = newId("cus");
      await app.prisma.subscription.update({ where: { userId }, data: { stripeCustomerId } });
      return stripeCustomerId;
    },
    /** Sets the state at Stripe. */
    subscribe: (subscription: Partial<FakeSubscription> & { customer: string }) => {
      const full = { id: newId("sub"), status: "active", created: 1000, ...subscription };
      fake.subscriptions.set(full.id, full);
      return full;
    },
    deliver: async (event: EventOptions) => {
      const { payload, signature } = signedEvent(event);
      return postWebhook(app, payload, signature);
    },
  };
}
