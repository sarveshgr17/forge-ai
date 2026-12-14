import { describe, expect, test } from "vitest";
import { AppError, normalizePath } from "../src/index.js";

describe("normalizePath", () => {
  test("§6.6 normalizePath strips one leading slash and keeps valid characters", () => {
    expect(normalizePath("src/App.tsx")).toBe("src/App.tsx");
    expect(normalizePath("/src/App.tsx")).toBe("src/App.tsx");
    expect(normalizePath("src/@components/My File_1-v2.tsx")).toBe(
      "src/@components/My File_1-v2.tsx",
    );
    expect(normalizePath("a".repeat(200))).toBe("a".repeat(200));
  });

  test("§6.6 normalizePath rejects invalid paths with 400 INVALID_PATH", () => {
    const invalidPaths = [
      "",
      "/",
      "a".repeat(201),
      "../x",
      "src/../x",
      "./src/App.tsx",
      "src/./App.tsx",
      "a//b",
      "//etc/passwd",
      "src/",
      "src\\App.tsx",
      "node_modules/x",
      ".git/config",
      ".env",
      ".env.local",
      "src/file$name.ts",
    ];

    for (const input of invalidPaths) {
      let caught: unknown;
      try {
        normalizePath(input);
      } catch (err) {
        caught = err;
      }
      expect(caught, `expected ${JSON.stringify(input)} to throw`).toBeInstanceOf(AppError);
      const appErr = caught as AppError;
      expect(appErr.status).toBe(400);
      expect(appErr.code).toBe("INVALID_PATH");
    }
  });
});
