import { describe, expect, it } from "vitest";
import { DAILY_TOKEN_LIMIT } from "../../src/modules/billing/plans.ts";
import { gate } from "../ai/model.ts";
import { createActor } from "../helpers.ts";
import { billingOf, newId, postWebhook, signedEvent, startBilling } from "./stripe-fake.ts";

const now = () => Math.floor(Date.now() / 1000);

describe("the signature", () => {
  it("must be there, be right, be recent and fit the exact body", async () => {
    const { app, ada, fake, subscribe, becomeCustomer, row } = await startBilling();
    const customer = await becomeCustomer();
    subscribe({ customer });
    const before = await row();

    const good = signedEvent({ customer });
    const forged = signedEvent({ customer }, { secret: "whsec_other" });
    const old = signedEvent({ customer }, { timestamp: now() - 3600 });
    const attempts = [
      postWebhook(app, good.payload),
      postWebhook(app, good.payload, "nonsense"),
      postWebhook(app, forged.payload, forged.signature),
      postWebhook(app, old.payload, old.signature),
      postWebhook(app, `${good.payload} `, good.signature),
    ];
    for (const response of await Promise.all(attempts)) expect(response.statusCode).toBe(400);
    expect(fake.requests).toEqual([]);
    expect(await row()).toEqual(before);
    expect((await billingOf(ada)).subscription.plan).toBe("FREE");

    expect((await postWebhook(app, good.payload, good.signature)).statusCode).toBe(200);
  });

  it("is checked on the bytes, not on JSON that was parsed and written again", async () => {
    const { app, becomeCustomer } = await startBilling();
    const customer = await becomeCustomer();
    const { payload, signature } = signedEvent({ customer, object: { name: "Zoë 🎉" } });
    expect((await postWebhook(app, payload, signature)).statusCode).toBe(200);
  });

  it("other routes still parse JSON", async () => {
    const { ada } = await startBilling();
    expect((await ada.send("POST", "/api/projects", { name: "x" })).statusCode).toBe(201);
  });
});

describe("a subscription", () => {
  it("is copied from Stripe, and raises the limit", async () => {
    const { ada, deliver, subscribe, becomeCustomer, row } = await startBilling();
    const customer = await becomeCustomer();
    const { id } = subscribe({ customer, periodEnd: 2_000_000_000 });
    const created = now();
    expect((await deliver({ customer, created })).statusCode).toBe(200);
    expect(await row()).toMatchObject({
      plan: "PRO",
      status: "ACTIVE",
      stripeCustomerId: customer,
      stripeSubscriptionId: id,
      stripePriceId: "price_pro",
      currentPeriodEnd: new Date(2_000_000_000_000),
      cancelAtPeriodEnd: false,
      lastStripeEventAt: new Date(created * 1000),
    });
    const { subscription, usage } = await billingOf(ada);
    expect(subscription).toMatchObject({ plan: "PRO", status: "ACTIVE" });
    expect(usage.limitTokens).toBe(DAILY_TOKEN_LIMIT.PRO);
  });

  it("starts with the checkout's own event too", async () => {
    const { deliver, subscribe, becomeCustomer, row } = await startBilling();
    const customer = await becomeCustomer();
    subscribe({ customer });
    await deliver({ customer, type: "checkout.session.completed" });
    expect(await row()).toMatchObject({ plan: "PRO" });
  });

  it("loses the higher limit when a payment fails, and the plan when it ends", async () => {
    const { ada, deliver, subscribe, becomeCustomer, row } = await startBilling();
    const customer = await becomeCustomer();
    const subscription = subscribe({ customer, status: "past_due" });
    await deliver({ customer });
    expect(await row()).toMatchObject({ plan: "PRO", status: "PAST_DUE" });
    expect((await billingOf(ada)).usage.limitTokens).toBe(DAILY_TOKEN_LIMIT.FREE);
    subscribe({ ...subscription, status: "canceled" });
    await deliver({ customer, type: "customer.subscription.deleted" });
    expect(await row()).toMatchObject({ plan: "FREE", status: "CANCELED" });
  });

  it("shows a cancellation that is still to come, in either of Stripe's forms", async () => {
    const { deliver, subscribe, becomeCustomer, row } = await startBilling();
    const customer = await becomeCustomer();
    const subscription = subscribe({ customer, cancelAtPeriodEnd: true });
    await deliver({ customer });
    expect(await row()).toMatchObject({ plan: "PRO", cancelAtPeriodEnd: true });
    subscribe({ ...subscription, cancelAtPeriodEnd: false });
    await deliver({ customer });
    expect(await row()).toMatchObject({ cancelAtPeriodEnd: false });
    subscribe({ ...subscription, cancelAtPeriodEnd: false, cancelAt: 4_000_000_000 });
    await deliver({ customer });
    expect(await row()).toMatchObject({ cancelAtPeriodEnd: true });
  });

  it("for some other price does not give PRO", async () => {
    const { deliver, subscribe, becomeCustomer, row } = await startBilling();
    const customer = await becomeCustomer();
    subscribe({ customer, price: "price_other" });
    await deliver({ customer });
    expect(await row()).toMatchObject({ plan: "FREE", stripePriceId: "price_other" });
  });
});

describe("events that come twice or in the wrong order", () => {
  it("a duplicate changes nothing", async () => {
    const { app, subscribe, becomeCustomer, row } = await startBilling();
    const customer = await becomeCustomer();
    subscribe({ customer });
    const { payload, signature } = signedEvent({ customer });
    const state = async () => ({ ...(await row()), updatedAt: null });
    await postWebhook(app, payload, signature);
    const once = await state();
    expect(once.plan).toBe("PRO");
    const again = await Promise.all([1, 2, 3].map(() => postWebhook(app, payload, signature)));
    expect(again.map(({ statusCode }) => statusCode)).toEqual([200, 200, 200]);
    expect(await state()).toEqual(once);
  });

  it("an older event cannot undo a newer one, and is not even looked up", async () => {
    const { deliver, subscribe, becomeCustomer, row, routes } = await startBilling();
    const customer = await becomeCustomer();
    subscribe({ customer, status: "canceled" });
    const created = now();
    await deliver({ customer, created, type: "customer.subscription.deleted" });
    const lookups = routes().length;
    const late = await deliver({ customer, created: created - 60, object: { status: "active" } });
    expect(late.statusCode).toBe(200);
    expect(routes()).toHaveLength(lookups);
    expect(await row()).toMatchObject({
      plan: "FREE",
      status: "CANCELED",
      lastStripeEventAt: new Date(created * 1000),
    });
  });

  it("an event of the same second is looked up, because either may be the later one", async () => {
    const { deliver, subscribe, becomeCustomer, row } = await startBilling();
    const customer = await becomeCustomer();
    const created = now();
    const subscription = subscribe({ customer, status: "incomplete" });
    await deliver({ customer, created });
    subscribe({ ...subscription, status: "active" });
    await deliver({ customer, created });
    expect(await row()).toMatchObject({ status: "ACTIVE" });
  });

  it("every order ends in the state that Stripe has, whatever the events say", async () => {
    const { deliver, subscribe, becomeCustomer, row } = await startBilling();
    const customer = await becomeCustomer();
    subscribe({ customer });
    const base = now();
    const events = [3, 1, 2, 0].map((age) =>
      deliver({ customer, created: base - age, object: { status: "canceled" } }),
    );
    for (const { statusCode } of await Promise.all(events)) expect(statusCode).toBe(200);
    expect(await row()).toMatchObject({
      plan: "PRO",
      status: "ACTIVE",
      lastStripeEventAt: new Date(base * 1000),
    });
  });

  it("a slow answer from Stripe cannot overwrite a newer one", async () => {
    const { deliver, subscribe, becomeCustomer, row, fake } = await startBilling();
    const customer = await becomeCustomer();
    const subscription = subscribe({ customer, status: "active" });
    const [asked, release] = [gate(), gate()];
    fake.beforeAnswer = async () => {
      asked.open();
      await release.opened;
    };
    const first = deliver({ customer }); // will be told "active"
    await asked.opened;
    subscribe({ ...subscription, status: "canceled" });
    const second = deliver({ customer });
    release.open();
    await Promise.all([first, second]);
    expect(await row()).toMatchObject({ plan: "FREE", status: "CANCELED" });
  });

  it("the end of an old subscription does not end the new one", async () => {
    const { deliver, subscribe, becomeCustomer, row } = await startBilling();
    const customer = await becomeCustomer();
    subscribe({ customer, status: "canceled", created: 1000 });
    const current = subscribe({ customer, status: "active", created: 2000 });
    await deliver({ customer });
    await deliver({ customer, type: "customer.subscription.deleted" });
    expect(await row()).toMatchObject({ plan: "PRO", stripeSubscriptionId: current.id });

    subscribe({ customer, status: "incomplete_expired", created: 3000 });
    await deliver({ customer });
    expect(await row()).toMatchObject({ plan: "PRO", stripeSubscriptionId: current.id });
  });
});

it("accepts and ignores customers and events that are not ours", async () => {
  const { app, deliver, becomeCustomer, fake } = await startBilling();
  const customer = await becomeCustomer();
  expect((await deliver({ customer: newId("cus") })).statusCode).toBe(200);
  expect((await deliver({ customer, type: "invoice.paid" })).statusCode).toBe(200);
  const { payload, signature } = signedEvent({ customer: "", object: { customer: null } });
  expect((await postWebhook(app, payload, signature)).statusCode).toBe(200);
  expect(fake.requests).toEqual([]);
});

it("changes only the customer's own user", async () => {
  const { app, deliver, subscribe, becomeCustomer, row } = await startBilling();
  const eve = await createActor(app);
  const customer = await becomeCustomer();
  await becomeCustomer(eve);
  subscribe({ customer });
  await deliver({ customer });
  expect(await row()).toMatchObject({ plan: "PRO" });
  expect(await row(eve.userId)).toMatchObject({ plan: "FREE", stripeSubscriptionId: null });
});

it("answers 503 when Stripe is down, so that Stripe sends the event again", async () => {
  const { deliver, subscribe, becomeCustomer, row, fake } = await startBilling();
  const customer = await becomeCustomer();
  subscribe({ customer });
  const event = { customer, id: newId("evt"), created: now() };
  fake.isDown = true;
  expect((await deliver(event)).statusCode).toBe(503);
  expect(await row()).toMatchObject({ plan: "FREE", lastStripeEventAt: null });
  fake.isDown = false;
  expect((await deliver(event)).statusCode).toBe(200);
  expect(await row()).toMatchObject({ plan: "PRO" });
});
