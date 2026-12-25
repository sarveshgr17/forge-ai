import { expect, it, vi } from "vitest";
import { startApp } from "./helpers.ts";

it("/health and /ready answer when everything is up", async () => {
  const app = await startApp();
  expect((await app.inject("/health")).statusCode).toBe(200);
  const ready = await app.inject("/ready");
  expect(ready.statusCode).toBe(200);
  expect(ready.json()).toEqual({ status: "ok", checks: { postgres: "ok", redis: "ok" } });
});

it("/ready is 503 when a dependency is down, and /health stays 200", async () => {
  const app = await startApp();
  vi.spyOn(app.redis, "ping").mockRejectedValue(new Error("secret-host refused"));
  const ready = await app.inject("/ready");
  expect(ready.statusCode).toBe(503);
  expect(ready.json()).toEqual({ status: "unavailable", checks: { postgres: "ok", redis: "failed" } });
  expect((await app.inject("/health")).statusCode).toBe(200);
});

it("unexpected errors and unknown routes use the shared error body, without internals", async () => {
  const app = await startApp((instance) => {
    instance.get("/boom", () => { throw new Error("secret detail"); });
  });
  const boom = await app.inject("/boom");
  expect(boom.statusCode).toBe(500);
  expect(boom.json()).toMatchObject({ error: { code: "INTERNAL" } });
  expect(boom.body).not.toContain("secret");
  const missing = await app.inject("/nope");
  expect(missing.statusCode).toBe(404);
  expect(missing.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
});
