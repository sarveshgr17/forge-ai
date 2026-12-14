import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../src/app.js";

const JWT_SECRET = "test-jwt-secret-must-be-at-least-32-bytes";
const WEB_ORIGIN = "http://localhost:5173";

interface RecordedRequest {
  service: string;
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

async function startStubUpstream(name: string, recorded: RecordedRequest[]) {
  const app = Fastify();
  app.addContentTypeParser("*", { parseAs: "string" }, (_req, body, done) => {
    done(null, body);
  });

  app.get("/usage/sse-test", async (_req, reply) => {
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      "x-accel-buffering": "no",
    });
    for (let i = 1; i <= 3; i += 1) {
      reply.raw.write(`data: {"chunk":${i}}\n\n`);
      if (i < 3) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    reply.raw.end();
    return reply;
  });

  app.all("/*", async (req) => {
    recorded.push({
      service: name,
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: req.body,
    });
    if (name === "intelligence" && req.url === "/projects/42/chat") {
      return { ok: true };
    }
    return { upstream: name, path: req.url };
  });

  const url = await app.listen({ port: 0, host: "127.0.0.1" });
  return { app, url };
}

async function signToken(
  sub: string,
  email: string,
  secret = JWT_SECRET,
  exp: string | number = "7d",
) {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setExpirationTime(exp)
    .sign(new TextEncoder().encode(secret));
}

describe("gateway Phase 1 (GW-1..GW-8, AUTH-3)", () => {
  let redisContainer: StartedRedisContainer;
  let redis: Redis;
  let accountStub: { app: FastifyInstance; url: string };
  let workspaceStub: { app: FastifyInstance; url: string };
  let intelligenceStub: { app: FastifyInstance; url: string };
  let gatewayApp: FastifyInstance;
  let gatewayUrl: string;
  const recorded: RecordedRequest[] = [];

  beforeAll(async () => {
    redisContainer = await new RedisContainer("redis:7-alpine").start();
    redis = new Redis(redisContainer.getConnectionUrl());

    accountStub = await startStubUpstream("account", recorded);
    workspaceStub = await startStubUpstream("workspace", recorded);
    intelligenceStub = await startStubUpstream("intelligence", recorded);

    gatewayApp = buildApp({
      checkRedis: async () => (await redis.ping()) === "PONG",
      redis,
      jwtSecret: JWT_SECRET,
      accountUrl: accountStub.url,
      workspaceUrl: workspaceStub.url,
      intelligenceUrl: intelligenceStub.url,
      webOrigin: WEB_ORIGIN,
    });
    gatewayUrl = await gatewayApp.listen({ port: 0, host: "127.0.0.1" });
  }, 60_000);

  afterAll(async () => {
    await gatewayApp?.close();
    await accountStub?.app.close();
    await workspaceStub?.app.close();
    await intelligenceStub?.app.close();
    await redis?.quit();
    await redisContainer?.stop();
  }, 30_000);

  beforeEach(async () => {
    recorded.length = 0;
    await redis.flushall();
  });

  test("GW-1 routes /api/auth/*, /api/billing/*, /api/projects/:id/chat, /api/usage/*, and /api/projects/* stripping /api", async () => {
    const token = await signToken("7", "u@example.com");
    const authHeaders = { authorization: `Bearer ${token}` };

    const cases: Array<{
      method: "GET" | "POST";
      path: string;
      upstream: string;
      expectedPath: string;
      auth: boolean;
    }> = [
      { method: "POST", path: "/api/auth/login", upstream: "account", expectedPath: "/auth/login", auth: false },
      { method: "GET", path: "/api/billing/plans", upstream: "account", expectedPath: "/billing/plans", auth: false },
      { method: "POST", path: "/api/projects/42/chat", upstream: "intelligence", expectedPath: "/projects/42/chat", auth: true },
      { method: "GET", path: "/api/usage/today", upstream: "intelligence", expectedPath: "/usage/today", auth: true },
      { method: "GET", path: "/api/projects/42/files?tree=1", upstream: "workspace", expectedPath: "/projects/42/files?tree=1", auth: true },
    ];

    for (const c of cases) {
      const res = await fetch(`${gatewayUrl}${c.path}`, {
        method: c.method,
        headers: {
          ...(c.auth ? authHeaders : {}),
          ...(c.method === "POST" ? { "content-type": "application/json" } : {}),
        },
        body: c.method === "POST" ? JSON.stringify({ ok: true }) : undefined,
      });
      expect(res.status).toBe(200);
      const last = recorded.at(-1);
      expect(last?.service).toBe(c.upstream);
      expect(last?.url).toBe(c.expectedPath);
    }
  });

  test("GW-2 rejects unauthenticated requests on protected routes with 401 and forwards valid tokens", async () => {
    const noToken = await fetch(`${gatewayUrl}/api/auth/me`);
    expect(noToken.status).toBe(401);
    expect(((await noToken.json()) as { error: string }).error).toBe("UNAUTHENTICATED");

    const publicRes = await fetch(`${gatewayUrl}/api/billing/plans`);
    expect(publicRes.status).toBe(200);

    const token = await signToken("12", "me@example.com");
    const authed = await fetch(`${gatewayUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(authed.status).toBe(200);
  });

  test("AUTH-3 rejects token with bad signature or expired exp", async () => {
    const badSig = await signToken("1", "a@example.com", "wrong-secret-at-least-32-characters-long");
    const badRes = await fetch(`${gatewayUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${badSig}` },
    });
    expect(badRes.status).toBe(401);
    expect(((await badRes.json()) as { error: string }).error).toBe("UNAUTHENTICATED");

    const expired = await signToken("1", "a@example.com", JWT_SECRET, Math.floor(Date.now() / 1000) - 60);
    const expRes = await fetch(`${gatewayUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${expired}` },
    });
    expect(expRes.status).toBe(401);
    expect(((await expRes.json()) as { error: string }).error).toBe("UNAUTHENTICATED");
  });

  test("GW-3 removes forged x-user-id header and sets x-user-id from JWT sub", async () => {
    const token = await signToken("99", "real@example.com");
    const res = await fetch(`${gatewayUrl}/api/auth/me`, {
      headers: {
        authorization: `Bearer ${token}`,
        "x-user-id": "1",
      },
    });
    expect(res.status).toBe(200);
    expect(recorded.at(-1)?.headers["x-user-id"]).toBe("99");

    await fetch(`${gatewayUrl}/api/billing/plans`, {
      headers: { "x-user-id": "1" },
    });
    expect(recorded.at(-1)?.headers["x-user-id"]).toBeUndefined();
  });

  test("GW-4 blocks /api/internal/anything with 404 NOT_FOUND", async () => {
    const token = await signToken("1", "a@example.com");
    const res = await fetch(`${gatewayUrl}/api/internal/users/1/plan`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe("NOT_FOUND");
    expect(recorded).toHaveLength(0);
  });

  test("GW-5 streams SSE chunks unbuffered across a real listening gateway server", async () => {
    const token = await signToken("5", "sse@example.com");
    const res = await fetch(`${gatewayUrl}/api/usage/sse-test`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const chunkTimes: number[] = [];
    const chunks: string[] = [];

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(decoder.decode(value, { stream: true }));
      chunkTimes.push(Date.now());
    }

    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.join("")).toContain('"chunk":1');
    expect(chunks.join("")).toContain('"chunk":3');
    expect(chunkTimes.at(-1)! - chunkTimes[0]!).toBeGreaterThanOrEqual(300);
  });

  test("GW-6 enforces 120 req/min per IP (10 req/min for POST /api/auth/signup and POST /api/auth/login) in Redis with §6.2 429 RATE_LIMITED", async () => {
    for (let i = 0; i < 10; i += 1) {
      const res = await fetch(`${gatewayUrl}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "a@b.com", password: "password123" }),
      });
      expect(res.status).toBe(200);
    }

    const eleventhLogin = await fetch(`${gatewayUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "a@b.com", password: "password123" }),
    });
    expect(eleventhLogin.status).toBe(429);
    const loginErr = await eleventhLogin.json();
    expect(loginErr).toMatchObject({ status: 429, error: "RATE_LIMITED" });

    // Separate bucket: general /api routes still allow 120 requests/min
    for (let i = 0; i < 120; i += 1) {
      const res = await fetch(`${gatewayUrl}/api/billing/plans`);
      expect(res.status).toBe(200);
    }

    const overApiLimit = await fetch(`${gatewayUrl}/api/billing/plans`);
    expect(overApiLimit.status).toBe(429);
    expect(await overApiLimit.json()).toMatchObject({ status: 429, error: "RATE_LIMITED" });

    // /health and /livez are exempt
    expect((await fetch(`${gatewayUrl}/health`)).status).toBe(200);
    expect((await fetch(`${gatewayUrl}/livez`)).status).toBe(200);
  });

  test("GW-7 sets CORS headers for WEB_ORIGIN only", async () => {
    const allowed = await fetch(`${gatewayUrl}/api/billing/plans`, {
      headers: { origin: WEB_ORIGIN },
    });
    expect(allowed.headers.get("access-control-allow-origin")).toBe(WEB_ORIGIN);

    const blocked = await fetch(`${gatewayUrl}/api/billing/plans`, {
      headers: { origin: "https://evil.example.com" },
    });
    expect(blocked.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("GW-8 generates x-request-id when absent and forwards existing x-request-id upstream", async () => {
    await fetch(`${gatewayUrl}/api/billing/plans`);
    const generated = recorded.at(-1)?.headers["x-request-id"];
    expect(typeof generated).toBe("string");
    expect(generated).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );

    const customId = "22222222-3333-4444-8555-666666666666";
    await fetch(`${gatewayUrl}/api/billing/plans`, {
      headers: { "x-request-id": customId },
    });
    expect(recorded.at(-1)?.headers["x-request-id"]).toBe(customId);
  });
});
