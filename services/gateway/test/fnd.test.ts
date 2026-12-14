import { ErrorResponseSchema } from "@forge/common";
import { Redis } from "ioredis";
import { describe, expect, test, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { loadGatewayEnv } from "../src/env.js";

const BASE_ENV = {
  PORT: "3000",
  REDIS_URL: "redis://localhost:6379",
  JWT_SECRET: "0123456789abcdef0123456789abcdef",
  ACCOUNT_URL: "http://localhost:3001",
  WORKSPACE_URL: "http://localhost:3002",
  INTELLIGENCE_URL: "http://localhost:3003",
  WEB_ORIGIN: "http://localhost:5173",
};

function makeFakeRedis() {
  return {
    status: "ready",
    incr: async () => 1,
    pttl: async () => 60_000,
    eval: async () => [1, 60_000],
    defineCommand: () => {},
  } as unknown as Redis;
}

function makeDeps(checkRedis = async () => true) {
  return {
    checkRedis,
    redis: makeFakeRedis(),
    jwtSecret: BASE_ENV.JWT_SECRET,
    accountUrl: BASE_ENV.ACCOUNT_URL,
    workspaceUrl: BASE_ENV.WORKSPACE_URL,
    intelligenceUrl: BASE_ENV.INTELLIGENCE_URL,
    webOrigin: BASE_ENV.WEB_ORIGIN,
  };
}

describe("gateway Phase 0", () => {
  test("FND-3 GET /health returns 200 when Redis is ok and 503 when Redis fails while /livez returns 200", async () => {
    const okApp = buildApp(makeDeps(async () => true));
    const okHealth = await okApp.inject({ method: "GET", url: "/health" });
    expect(okHealth.statusCode).toBe(200);
    expect(okHealth.json()).toEqual({
      status: "ok",
      service: "gateway",
      checks: { redis: "ok" },
    });

    const okLivez = await okApp.inject({ method: "GET", url: "/livez" });
    expect(okLivez.statusCode).toBe(200);
    expect(okLivez.json()).toEqual({ status: "ok", service: "gateway" });

    const failApp = buildApp(makeDeps(async () => false));
    const failHealth = await failApp.inject({ method: "GET", url: "/health" });
    expect(failHealth.statusCode).toBe(503);
    expect(failHealth.json()).toEqual({
      status: "fail",
      service: "gateway",
      checks: { redis: "fail" },
    });
    expect((await failApp.inject({ method: "GET", url: "/livez" })).statusCode).toBe(200);
  });

  test("FND-4 unknown route returns 404 NOT_FOUND in shared error shape", async () => {
    const app = buildApp(makeDeps());
    const res = await app.inject({ method: "GET", url: "/unknown" });
    expect(res.statusCode).toBe(404);
    expect(ErrorResponseSchema.parse(res.json())).toEqual({
      status: 404,
      error: "NOT_FOUND",
      message: "Route GET /unknown not found",
    });
  });

  test("FND-5 missing REDIS_URL exits 1 with message naming REDIS_URL", () => {
    const stderr: string[] = [];
    const errSpy = vi.spyOn(console, "error").mockImplementation((...a) => stderr.push(a.join(" ")));
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
      throw new Error(`EXIT:${code}`);
    });
    try {
      const { REDIS_URL: _removed, ...rest } = BASE_ENV;
      expect(() => loadGatewayEnv(rest)).toThrow("EXIT:1");
      expect(stderr.join("\n")).toContain("REDIS_URL");
    } finally {
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  test("§6.1 JWT_SECRET shorter than 32 chars exits 1 naming JWT_SECRET", () => {
    const stderr: string[] = [];
    const errSpy = vi.spyOn(console, "error").mockImplementation((...a) => stderr.push(a.join(" ")));
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
      throw new Error(`EXIT:${code}`);
    });
    try {
      expect(() => loadGatewayEnv({ ...BASE_ENV, JWT_SECRET: "short" })).toThrow("EXIT:1");
      expect(stderr.join("\n")).toContain("JWT_SECRET");
    } finally {
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});
