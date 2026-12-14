import Fastify from "fastify";
import { describe, expect, test } from "vitest";
import { authPlugin, registerErrorHandlers } from "../src/server.js";

describe("authPlugin", () => {
  function createApp() {
    const app = Fastify();
    registerErrorHandlers(app);
    app.register(authPlugin, {
      publicRoutes: [{ method: "POST", path: "/auth/login" }],
    });

    app.get("/health", async () => ({ status: "ok" }));
    app.get("/livez", async () => ({ status: "ok" }));
    app.get("/internal/users/1/plan", async () => ({ planCode: "FREE" }));
    app.post("/auth/login", async () => ({ token: "ok" }));
    app.get("/projects", async (request) => ({ userId: request.userId }));

    return app;
  }

  test("§6.3 authPlugin sets request.userId from x-user-id and rejects missing or invalid values with 401 UNAUTHENTICATED", async () => {
    const app = createApp();

    const valid = await app.inject({
      method: "GET",
      url: "/projects",
      headers: { "x-user-id": "42" },
    });
    expect(valid.statusCode).toBe(200);
    expect(valid.json()).toEqual({ userId: 42 });

    for (const badHeader of [undefined, "", "0", "-5", "abc", "1.5"]) {
      const res = await app.inject({
        method: "GET",
        url: "/projects",
        headers: badHeader === undefined ? {} : { "x-user-id": badHeader },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error).toBe("UNAUTHENTICATED");
    }
  });

  test("§6.3 authPlugin skips x-user-id check on public, /health, /livez, and /internal/* routes", async () => {
    const app = createApp();

    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/livez" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/internal/users/1/plan" })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/auth/login" })).statusCode).toBe(200);
  });
});
