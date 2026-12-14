import Fastify from "fastify";
import { describe, expect, test } from "vitest";
import { requestIdPlugin } from "../src/server.js";

describe("requestIdPlugin", () => {
  test("§6.4 requestIdPlugin preserves incoming x-request-id or generates UUID v4", async () => {
    const app = Fastify();
    app.register(requestIdPlugin);
    app.get("/ping", async (request) => ({ requestId: request.requestId }));

    const generated = await app.inject({ method: "GET", url: "/ping" });
    expect(generated.statusCode).toBe(200);
    const genId = generated.json().requestId as string;
    expect(genId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(generated.headers["x-request-id"]).toBe(genId);

    const existingId = "11111111-2222-4333-8444-555555555555";
    const forwarded = await app.inject({
      method: "GET",
      url: "/ping",
      headers: { "x-request-id": existingId },
    });
    expect(forwarded.json().requestId).toBe(existingId);
    expect(forwarded.headers["x-request-id"]).toBe(existingId);
  });
});
