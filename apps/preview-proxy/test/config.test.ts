import { expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { env } from "./helpers.ts";

it.each(["INTERNAL_API_URL", "PREVIEW_API_TOKEN", "PREVIEW_SECRET", "PREVIEW_URL", "SITES_URL", "REDIS_URL"])(
  "needs %s",
  (name) => {
    expect(() => loadConfig({ ...env, [name]: undefined })).toThrow(name);
    expect(() => loadConfig({ ...env, [name]: "" })).toThrow(name);
  },
);

it("does not print a secret when something is wrong", () => {
  for (const name of ["PREVIEW_API_TOKEN", "PREVIEW_SECRET"]) {
    const load = () => loadConfig({ ...env, [name]: "too-short" });
    expect(load).toThrow(name);
    expect(load).not.toThrow("too-short");
  }
});

it("refuses a preview URL with a path", () => {
  expect(() => loadConfig({ ...env, PREVIEW_URL: "https://preview.test/x" })).toThrow("PREVIEW_URL");
});

it("runs without telemetry, and refuses a short metrics token", () => {
  expect(loadConfig(env).telemetry).toMatchObject({ metricsToken: "", otlpEndpoint: "" });
  expect(() => loadConfig({ ...env, METRICS_TOKEN: "too-short" })).toThrow("METRICS_TOKEN");
});
