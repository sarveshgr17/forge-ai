import { describe, expect, test } from "vitest";
import { AppError, RoleSchema, normalizePath } from "@forge/common";

describe("web Phase 0", () => {
  test("FND-1 browser-safe @forge/common exports work in web package", () => {
    expect(RoleSchema.parse("OWNER")).toBe("OWNER");
    expect(normalizePath("/src/App.tsx")).toBe("src/App.tsx");
    expect(new AppError(400, "INVALID_PATH", "bad")).toBeInstanceOf(Error);
  });
});
