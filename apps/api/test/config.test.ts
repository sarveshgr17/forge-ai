import { generateKeyPairSync } from "node:crypto";
import { expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { testEnv } from "./helpers.ts";

it.each([
  "DATABASE_URL",
  "REDIS_URL",
  "WEB_ORIGIN",
  "JWT_PRIVATE_KEY",
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "INTERNAL_API_TOKEN",
])(
  "names %s when it is missing or empty",
  (name) => {
    expect(() => loadConfig({ ...testEnv, [name]: undefined })).toThrow(name);
    expect(() => loadConfig({ ...testEnv, [name]: "" })).toThrow(name);
  },
);

it("refuses a key that is not Ed25519, without printing it", () => {
  const key = generateKeyPairSync("ec", { namedCurve: "P-256" })
    .privateKey.export({ format: "der", type: "pkcs8" })
    .toString("base64");
  expect(() => loadConfig({ ...testEnv, JWT_PRIVATE_KEY: key })).toThrow(/Ed25519/);
  expect(() => loadConfig({ ...testEnv, JWT_PRIVATE_KEY: key })).not.toThrow(key);
});

it("refuses a web origin with a path", () => {
  expect(() => loadConfig({ ...testEnv, WEB_ORIGIN: "https://forge.test/app" })).toThrow("WEB_ORIGIN");
});

it("refuses a short internal token, without printing it", () => {
  const load = () => loadConfig({ ...testEnv, INTERNAL_API_TOKEN: "too-short" });
  expect(load).toThrow("INTERNAL_API_TOKEN");
  expect(load).not.toThrow("too-short");
});
