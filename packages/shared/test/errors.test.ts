import { describe, expect, it } from "vitest";
import { DomainError, ERROR_CODES, ERROR_STATUS, errorResponseSchema } from "../src/index.ts";

describe("error codes", () => {
  it.each(ERROR_CODES)("%s has an HTTP error status", (code) => {
    expect(ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
    expect(ERROR_STATUS[code]).toBeLessThan(600);
  });

  it("maps no status to an undeclared code", () => {
    expect(Object.keys(ERROR_STATUS).sort()).toEqual([...ERROR_CODES].sort());
  });
});

describe("DomainError", () => {
  it("carries its code, status and message", () => {
    const error = new DomainError("STALE_SNAPSHOT", "The project has changed");
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: "DomainError",
      code: "STALE_SNAPSHOT",
      status: 409,
      message: "The project has changed",
    });
  });

  it("serialises to the shared error response without internals", () => {
    const error = new DomainError("NOT_FOUND", "No such project", { cause: new Error("SQL") });
    const body: unknown = JSON.parse(JSON.stringify(error));
    expect(body).toEqual({ error: { code: "NOT_FOUND", message: "No such project" } });
    expect(errorResponseSchema.safeParse(body).success).toBe(true);
  });
});
