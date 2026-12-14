import { ErrorResponseSchema } from "@forge/common";
import { describe, expect, test, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { loadAccountEnv } from "../src/env.js";

const TEST_JWT_SECRET = "0123456789abcdef0123456789abcdef";

describe("account Phase 0", () => {
  test("FND-3 GET /health returns 200 when Postgres is ok and 503 when Postgres fails while /livez returns 200", async () => {
    const okApp = buildApp({ checkPostgres: async () => true, jwtSecret: TEST_JWT_SECRET });
    const okHealth = await okApp.inject({ method: "GET", url: "/health" });
    expect(okHealth.statusCode).toBe(200);
    expect(okHealth.json()).toEqual({
      status: "ok",
      service: "account",
      checks: { postgres: "ok" },
    });

    const failApp = buildApp({ checkPostgres: async () => false, jwtSecret: TEST_JWT_SECRET });
    const failHealth = await failApp.inject({ method: "GET", url: "/health" });
    expect(failHealth.statusCode).toBe(503);
    expect(failHealth.json()).toEqual({
      status: "fail",
      service: "account",
      checks: { postgres: "fail" },
    });
    expect((await failApp.inject({ method: "GET", url: "/livez" })).statusCode).toBe(200);
  });

  test("FND-4 unknown route returns 404 NOT_FOUND in shared error shape", async () => {
    const app = buildApp({ checkPostgres: async () => true, jwtSecret: TEST_JWT_SECRET });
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
      expect(() => loadAccountEnv({ PORT: "3001", JWT_SECRET: TEST_JWT_SECRET })).toThrow("EXIT:1");
      expect(stderr.join("\n")).toContain("DATABASE_URL");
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
      expect(() =>
        loadAccountEnv({
          PORT: "3001",
          DATABASE_URL: "postgres://postgres:postgres@localhost:5432/account_db",
          JWT_SECRET: "too-short",
        }),
      ).toThrow("EXIT:1");
      expect(stderr.join("\n")).toContain("JWT_SECRET");
    } finally {
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});
