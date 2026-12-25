import https from "node:https";
import { expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config.ts";
import { createActor, errorCode, startApp, testEnv } from "../helpers.ts";
import { billingOf, postWebhook, signedEvent } from "./stripe-fake.ts";

const keys = {
  STRIPE_SECRET_KEY: "sk_test_fake",
  STRIPE_WEBHOOK_SECRET: "whsec_test",
  STRIPE_PRO_PRICE_ID: "price_pro",
};

it("the billing page works, and everything that needs Stripe answers 503 without calling it", async () => {
  const calls = [vi.spyOn(https, "request"), vi.spyOn(globalThis, "fetch")];
  const app = await startApp();
  const ada = await createActor(app);
  expect(await billingOf(ada)).toMatchObject({ isEnabled: false, subscription: { plan: "FREE" } });
  for (const action of ["checkout", "portal"]) {
    const response = await ada.send("POST", `/api/billing/${action}`);
    expect(response.statusCode).toBe(503);
    expect(errorCode(response)).toBe("SERVICE_UNAVAILABLE");
  }
  const { payload, signature } = signedEvent({ customer: "cus_1" });
  expect((await postWebhook(app, payload, signature)).statusCode).toBe(503);
  for (const call of calls) {
    expect(call).not.toHaveBeenCalled();
    call.mockRestore();
  }
});

it("still needs a signed-in user", async () => {
  const app = await startApp();
  for (const url of ["/api/billing/checkout", "/api/billing/portal"]) {
    expect((await app.inject({ method: "POST", url })).statusCode).toBe(401);
  }
});

it("wins over keys that are set", () => {
  expect(loadConfig({ ...testEnv, ...keys, STRIPE_DISABLED: "true" }).stripe).toBeNull();
});

it("must be said: without it, every key is needed", () => {
  const env = { ...testEnv, STRIPE_DISABLED: undefined };
  expect(loadConfig({ ...env, ...keys }).stripe).not.toBeNull();
  for (const name of Object.keys(keys)) {
    expect(() => loadConfig({ ...env, ...keys, [name]: "" })).toThrow(name);
  }
  expect(() => loadConfig({ ...env, ...keys, STRIPE_DISABLED: "yes" })).toThrow("STRIPE_DISABLED");
});
