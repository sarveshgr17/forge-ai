import { billingRedirectSchema } from "@forge/shared";
import { expect, it } from "vitest";
import { DAILY_THINK_LIMIT, DAILY_TOKEN_LIMIT } from "../../src/modules/billing/plans.ts";
import { reserveTokens } from "../../src/modules/billing/quota.ts";
import { type Actor, createActor, errorCode } from "../helpers.ts";
import { billingOf, PRO_PRICE, startBilling } from "./stripe-fake.ts";

const checkout = (actor: Actor) => actor.send("POST", "/api/billing/checkout");
const portal = (actor: Actor) => actor.send("POST", "/api/billing/portal");

it("needs a signed-in user", async () => {
  const { app, fake } = await startBilling();
  for (const [method, url] of [
    ["GET", "/api/billing"],
    ["POST", "/api/billing/checkout"],
    ["POST", "/api/billing/portal"],
  ] as const) {
    expect((await app.inject({ method, url })).statusCode, url).toBe(401);
    const headers = { authorization: "Bearer nope" };
    expect((await app.inject({ method, url, headers })).statusCode, url).toBe(401);
  }
  expect(fake.requests).toEqual([]);
});

it("shows the caller's own plan and today's usage", async () => {
  const { app, ada } = await startBilling();
  const eve = await createActor(app);
  const request = { userId: ada.userId, projectId: null, turnId: crypto.randomUUID(), model: "m" };
  await reserveTokens(app.prisma, { ...request, tokens: 1234, isThink: true });
  expect(await billingOf(ada)).toEqual({
    isEnabled: true,
    subscription: { plan: "FREE", status: "ACTIVE", currentPeriodEnd: null, cancelAtPeriodEnd: false },
    usage: { usedTokens: 1234, limitTokens: DAILY_TOKEN_LIMIT.FREE, think: { used: 1, limit: DAILY_THINK_LIMIT.FREE } },
  });
  expect((await billingOf(eve)).usage.usedTokens).toBe(0);
});

it("checkout sends the user to Stripe, with a customer of their own", async () => {
  const { ada, fake, row } = await startBilling();
  const response = await checkout(ada);
  expect(response.statusCode).toBe(200);
  expect(billingRedirectSchema.parse(response.json()).url).toBe("https://checkout.stripe.test/pay");
  const { stripeCustomerId } = await row();
  expect(stripeCustomerId).toMatch(/^cus_/);

  const session = fake.requests.find(({ route }) => route === "POST /v1/checkout/sessions");
  expect(Object.fromEntries(session?.params ?? [])).toMatchObject({
    mode: "subscription",
    customer: stripeCustomerId,
    "line_items[0][price]": PRO_PRICE,
    "line_items[0][quantity]": "1",
    success_url: "https://forge.test/billing?checkout=success",
    cancel_url: "https://forge.test/billing",
  });
  expect((await billingOf(ada)).subscription.plan).toBe("FREE"); // only Stripe's event changes it
});

it("creates one customer and sends a checkout idempotency key for concurrent opens", async () => {
  const { ada, fake, routes } = await startBilling();
  const responses = await Promise.all([checkout(ada), checkout(ada), checkout(ada)]);
  expect(responses.map(({ statusCode }) => statusCode)).toEqual([200, 200, 200]);
  await checkout(ada);
  expect(routes().filter((route) => route === "POST /v1/customers")).toHaveLength(1);
  const keys = fake.requests
    .filter(({ route }) => route === "POST /v1/checkout/sessions")
    .map(({ idempotencyKey }) => idempotencyKey);
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.every((key) => typeof key === "string" && key.startsWith(`forge-checkout-${ada.userId}-`))).toBe(true);
});

it("does not sell a second subscription, even if the event of the first is still on its way", async () => {
  const { ada, subscribe, becomeCustomer, row, routes } = await startBilling();
  const customer = await becomeCustomer();
  const subscription = subscribe({ customer });
  const response = await checkout(ada);
  expect(response.statusCode).toBe(409);
  expect(errorCode(response)).toBe("ALREADY_SUBSCRIBED");
  expect(routes()).not.toContain("POST /v1/checkout/sessions");
  expect(await row()).toMatchObject({ plan: "PRO" });

  subscribe({ ...subscription, status: "canceled" });
  expect((await checkout(ada)).statusCode).toBe(200);
});

it("the portal opens for the caller's own customer only", async () => {
  const { app, ada, fake, becomeCustomer } = await startBilling();
  const customer = await becomeCustomer();
  const eve = await createActor(app);
  const refused = await eve.send("POST", "/api/billing/portal", { customer });
  expect(refused.statusCode).toBe(404);
  expect(fake.requests).toEqual([]);

  const response = await portal(ada);
  expect(billingRedirectSchema.parse(response.json()).url).toBe("https://billing.stripe.test/p");
  expect(Object.fromEntries(fake.requests[0]?.params ?? [])).toEqual({
    customer,
    return_url: "https://forge.test/billing",
  });
});

it("answers 503 when Stripe is down", async () => {
  const { ada, fake, becomeCustomer } = await startBilling();
  fake.isDown = true;
  expect((await checkout(ada)).statusCode).toBe(503);
  await becomeCustomer();
  const response = await portal(ada);
  expect(response.statusCode).toBe(503);
  expect(response.body).not.toContain("Down");
});
