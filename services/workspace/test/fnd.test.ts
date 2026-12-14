import { ErrorResponseSchema } from "@forge/common";
import { describe, expect, test, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { loadWorkspaceEnv } from "../src/env.js";

describe("workspace Phase 0", () => {
  test("FND-3 GET /health checks Postgres, Redis, and MinIO and returns 503 when any fails", async () => {
    const okApp = buildApp({
      checkPostgres: async () => true,
      checkRedis: async () => true,
      checkMinio: async () => true,
    });
    const okHealth = await okApp.inject({ method: "GET", url: "/health" });
    expect(okHealth.statusCode).toBe(200);
    expect(okHealth.json()).toEqual({
      status: "ok",
      service: "workspace",
      checks: { postgres: "ok", redis: "ok", minio: "ok" },
    });

    const failApp = buildApp({
      checkPostgres: async () => true,
      checkRedis: async () => false,
      checkMinio: async () => true,
    });
    const failHealth = await failApp.inject({ method: "GET", url: "/health" });
    expect(failHealth.statusCode).toBe(503);
    expect(failHealth.json()).toEqual({
      status: "fail",
      service: "workspace",
      checks: { postgres: "ok", redis: "fail", minio: "ok" },
    });
    expect((await failApp.inject({ method: "GET", url: "/livez" })).statusCode).toBe(200);
  });

  test("FND-4 unknown route returns 404 NOT_FOUND in shared error shape", async () => {
    const app = buildApp({
      checkPostgres: async () => true,
      checkRedis: async () => true,
      checkMinio: async () => true,
    });
    const res = await app.inject({ method: "GET", url: "/missing" });
    expect(res.statusCode).toBe(404);
    expect(ErrorResponseSchema.parse(res.json()).error).toBe("NOT_FOUND");
  });

  test("FND-5 missing DATABASE_URL exits 1 with message naming DATABASE_URL", () => {
    const stderr: string[] = [];
    const errSpy = vi.spyOn(console, "error").mockImplementation((...a) => stderr.push(a.join(" ")));
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
      throw new Error(`EXIT:${code}`);
    });
    try {
      expect(() => loadWorkspaceEnv({ PORT: "3002" })).toThrow("EXIT:1");
      expect(stderr.join("\n")).toContain("DATABASE_URL");
    } finally {
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});
