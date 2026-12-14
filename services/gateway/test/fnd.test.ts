import { ErrorResponseSchema } from "@forge/common";
import { describe, expect, test, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { loadGatewayEnv } from "../src/env.js";

describe("gateway Phase 0", () => {
  test("FND-3 GET /health returns 200 when Redis is ok and 503 when Redis fails while /livez returns 200", async () => {
    const okApp = buildApp({ checkRedis: async () => true });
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

    const failApp = buildApp({ checkRedis: async () => false });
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
    const app = buildApp({ checkRedis: async () => true });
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
      expect(() => loadGatewayEnv({ PORT: "3000" })).toThrow("EXIT:1");
      expect(stderr.join("\n")).toContain("REDIS_URL");
    } finally {
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});
