import type { AddressInfo } from "node:net";
import { describe, expect, test, vi } from "vitest";
import { loadPreviewProxyEnv } from "../src/env.js";
import { createServer } from "../src/server.js";

async function requestJson(url: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url);
  return { status: res.status, body: await res.json() };
}

describe("preview-proxy Phase 0", () => {
  test("FND-3 GET /health returns 200 when Redis is ok and 503 when Redis fails while /livez returns 200", async () => {
    const okServer = createServer({ checkRedis: async () => true });
    await new Promise<void>((resolve) => okServer.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = okServer.address() as AddressInfo;
      const health = await requestJson(`http://127.0.0.1:${port}/health`);
      expect(health.status).toBe(200);
      expect(health.body).toEqual({
        status: "ok",
        service: "preview-proxy",
        checks: { redis: "ok" },
      });

      const livez = await requestJson(`http://127.0.0.1:${port}/livez`);
      expect(livez.status).toBe(200);
      expect(livez.body).toEqual({ status: "ok", service: "preview-proxy" });
    } finally {
      await new Promise<void>((resolve, reject) =>
        okServer.close((err) => (err ? reject(err) : resolve())),
      );
    }

    const failServer = createServer({ checkRedis: async () => false });
    await new Promise<void>((resolve) => failServer.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = failServer.address() as AddressInfo;
      const health = await requestJson(`http://127.0.0.1:${port}/health`);
      expect(health.status).toBe(503);
      expect(health.body).toEqual({
        status: "fail",
        service: "preview-proxy",
        checks: { redis: "fail" },
      });
      const livez = await requestJson(`http://127.0.0.1:${port}/livez`);
      expect(livez.status).toBe(200);
    } finally {
      await new Promise<void>((resolve, reject) =>
        failServer.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });

  test("FND-5 missing REDIS_URL exits 1 with message naming REDIS_URL", () => {
    const stderr: string[] = [];
    const errSpy = vi.spyOn(console, "error").mockImplementation((...a) => stderr.push(a.join(" ")));
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
      throw new Error(`EXIT:${code}`);
    });
    try {
      expect(() => loadPreviewProxyEnv({ PORT: "3004" })).toThrow("EXIT:1");
      expect(stderr.join("\n")).toContain("REDIS_URL");
    } finally {
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});
