import { describe, expect, it } from "vitest";
import {
  checkResultSchema,
  deployJobSchema,
  MAX_CHECK_OUTPUT,
  previewRouteKey,
  previewRouteSchema,
  reportStatusSchema,
  SANDBOX_ERROR_CODES,
  sandboxFilesSchema,
} from "../src/index.ts";

const sessionId = "0193f0e0-7c00-7000-8000-000000000000";
const slug = "abcdefghijkl012345678901";
const sha256 = "a".repeat(64);

describe("reportStatusSchema", () => {
  it.each(["PROVISIONING", "SYNCING", "INSTALLING", "READY"])("accepts %s", (status) => {
    expect(reportStatusSchema.parse({ status })).toEqual({ status });
  });

  it("needs a known reason for FAILED", () => {
    for (const errorCode of SANDBOX_ERROR_CODES) {
      expect(reportStatusSchema.safeParse({ status: "FAILED", errorCode }).success).toBe(true);
    }
    expect(reportStatusSchema.safeParse({ status: "FAILED" }).success).toBe(false);
    expect(reportStatusSchema.safeParse({ status: "FAILED", errorCode: "x" }).success).toBe(false);
  });

  it.each(["QUEUED", "STOPPED", "EXPIRED"])("does not let the runner set %s", (status) => {
    expect(reportStatusSchema.safeParse({ status }).success).toBe(false);
  });
});

it("sandboxFilesSchema refuses unsafe paths, both to write and to delete", () => {
  const file = { path: "src/a.ts", sha256, sizeBytes: 1, url: "http://storage.test/blobs/a" };
  const valid = { snapshotId: sessionId, files: [file], deleted: ["b.ts"] };
  expect(sandboxFilesSchema.parse(valid)).toEqual(valid);
  for (const bad of [
    { ...valid, files: [{ ...file, path: "../a" }] },
    { ...valid, deleted: ["/etc/passwd"] },
  ]) {
    expect(sandboxFilesSchema.safeParse(bad).success).toBe(false);
  }
});

it("jobs and preview routes are validated", () => {
  const job = { sessionId, slug, endsBy: "2026-12-25T12:00:00.000Z" };
  expect(deployJobSchema.parse(job)).toEqual(job);
  expect(deployJobSchema.safeParse({ ...job, slug: "short" }).success).toBe(false);
  const route = { sessionId, target: "http://forge-sandbox-1:5173" };
  expect(previewRouteSchema.parse(route)).toEqual(route);
  expect(previewRouteKey(slug)).toBe(`forge:preview:${slug}`);
});

describe("checkResultSchema", () => {
  it("has output only if the app did not build, and not too much of it", () => {
    expect(checkResultSchema.parse({ status: "passed" })).toEqual({ status: "passed" });
    expect(checkResultSchema.safeParse({ status: "failed" }).success).toBe(false);
    const failed = (length: number) => ({ status: "failed", output: "x".repeat(length) });
    expect(checkResultSchema.safeParse(failed(MAX_CHECK_OUTPUT)).success).toBe(true);
    expect(checkResultSchema.safeParse(failed(MAX_CHECK_OUTPUT + 1)).success).toBe(false);
  });
});
