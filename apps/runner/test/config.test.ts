import { expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const env = {
  INTERNAL_API_URL: "http://api:3001",
  INTERNAL_API_TOKEN: "t".repeat(32),
  REDIS_URL: "redis://redis:6379",
};

it.each(["INTERNAL_API_URL", "INTERNAL_API_TOKEN", "REDIS_URL"])("needs %s", (name) => {
  expect(() => loadConfig({ ...env, [name]: undefined })).toThrow(name);
});

it("does not print the token when something is wrong", () => {
  const load = () => loadConfig({ ...env, INTERNAL_API_TOKEN: "too-short" });
  expect(load).toThrow("INTERNAL_API_TOKEN");
  expect(load).not.toThrow("too-short");
});
