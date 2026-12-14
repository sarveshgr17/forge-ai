import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { loadEnv } from "../src/server.js";

describe("loadEnv", () => {
  test("FND-5 loadEnv exits 1 with message naming missing DATABASE_URL", () => {
    const schema = z.object({
      PORT: z.coerce.number().int().positive(),
      DATABASE_URL: z.string().min(1),
    });

    const stderrChunks: string[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
      stderrChunks.push(args.map(String).join(" "));
    });
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
      throw new Error(`EXIT:${code}`);
    });

    try {
      expect(() => loadEnv(schema, { PORT: "3000" })).toThrow("EXIT:1");
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(stderrChunks.join("\n")).toContain("DATABASE_URL");
    } finally {
      errorSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  test("§6.1 loadEnv returns parsed typed config when env is valid", () => {
    const schema = z.object({
      PORT: z.coerce.number().int().positive(),
      NODE_ENV: z.enum(["development", "test", "production"]),
    });

    const config = loadEnv(schema, { PORT: "4001", NODE_ENV: "test" });
    expect(config).toEqual({ PORT: 4001, NODE_ENV: "test" });
  });
});
