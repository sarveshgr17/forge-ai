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
  "PREVIEW_API_TOKEN",
  "PREVIEW_SECRET",
  "PREVIEW_URL",
  "SITES_URL",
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

it("refuses the same token for the runner and the preview proxy", () => {
  const load = () => loadConfig({ ...testEnv, PREVIEW_API_TOKEN: testEnv.INTERNAL_API_TOKEN });
  expect(load).toThrow("PREVIEW_API_TOKEN");
});

it("needs an address for email and a sender, unless email is switched off", () => {
  const env = { ...testEnv, EMAIL_DISABLED: undefined };
  expect(() => loadConfig(env)).toThrow("SMTP_URL");
  expect(() => loadConfig({ ...env, SMTP_URL: "smtp://mail.test:25" })).toThrow("EMAIL_FROM");
  const { mail } = loadConfig({ ...env, SMTP_URL: "smtp://mail.test:25", EMAIL_FROM: "a@b.test" });
  expect(mail).toEqual({ smtpUrl: "smtp://mail.test:25", from: "a@b.test" });
  expect(loadConfig(testEnv).mail).toBeNull();
});

it("refuses to publish apps where the previews are", () => {
  expect(() => loadConfig({ ...testEnv, SITES_URL: testEnv.PREVIEW_URL })).toThrow("SITES_URL");
});

it("refuses overlapping hostnames or shared registrable domains across web, preview, and sites", () => {
  expect(() => loadConfig({ ...testEnv, PREVIEW_URL: testEnv.WEB_ORIGIN })).toThrow("PREVIEW_URL");
  expect(() => loadConfig({ ...testEnv, SITES_URL: testEnv.WEB_ORIGIN })).toThrow("SITES_URL");
  expect(() => loadConfig({ ...testEnv, SITES_URL: "https://preview.forge.test:8443" })).toThrow("SITES_URL");
  expect(() =>
    loadConfig({
      ...testEnv,
      WEB_ORIGIN: "https://staging.forge.example",
      PREVIEW_URL: "https://preview.forge-staging.example",
      SITES_URL: "https://apps.forge-staging.example",
    }),
  ).toThrow("eTLD+1");
  expect(
    loadConfig({
      ...testEnv,
      WEB_ORIGIN: "https://staging.forge.example",
      PREVIEW_URL: "https://preview.forge-staging-usercontent.example",
      SITES_URL: "https://forge-staging-apps.example",
    }).sitesUrl,
  ).toBe("https://forge-staging-apps.example");
});

it("refuses a preview URL with a path", () => {
  expect(() => loadConfig({ ...testEnv, PREVIEW_URL: "https://preview.test/x" })).toThrow("PREVIEW_URL");
});

it("records Docker as the sandbox provider unless told otherwise", () => {
  expect(loadConfig(testEnv).sandbox.provider).toBe("DOCKER");
  expect(loadConfig({ ...testEnv, SANDBOX_PROVIDER: "K8S" }).sandbox.provider).toBe("K8S");
  expect(() => loadConfig({ ...testEnv, SANDBOX_PROVIDER: "podman" })).toThrow("SANDBOX_PROVIDER");
});

it("runs without telemetry, but refuses a short metrics token or one that opens more", () => {
  const { telemetry } = loadConfig({ ...testEnv, METRICS_TOKEN: undefined });
  expect(telemetry).toEqual({ metricsToken: "", otlpEndpoint: "", sampleRatio: 1 });
  for (const token of ["too-short", testEnv.INTERNAL_API_TOKEN, testEnv.PREVIEW_API_TOKEN]) {
    const load = () => loadConfig({ ...testEnv, METRICS_TOKEN: token });
    expect(load).toThrow("METRICS_TOKEN");
    expect(load).not.toThrow(token);
  }
});
