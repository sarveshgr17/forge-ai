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

it("runs sandboxes in Docker unless told otherwise", () => {
  const { provider } = loadConfig(env);
  expect(provider).toEqual({ kind: "DOCKER", apiUrl: new URL("http://docker-socket-proxy:2375") });
});

it("runs sandboxes in Kubernetes when asked to", () => {
  const image = "registry.test/forge-sandbox:1";
  const k8s = { ...env, SANDBOX_PROVIDER: "K8S", K8S_SANDBOX_IMAGE: image };
  expect(loadConfig(k8s).provider).toEqual({ kind: "K8S", namespace: "forge-sandbox", image });
  expect(loadConfig({ ...k8s, K8S_SANDBOX_NAMESPACE: "other" }).provider).toMatchObject({ namespace: "other" });
});

it("needs an image for Kubernetes, and refuses other providers", () => {
  expect(() => loadConfig({ ...env, SANDBOX_PROVIDER: "K8S" })).toThrow("K8S_SANDBOX_IMAGE");
  expect(() => loadConfig({ ...env, SANDBOX_PROVIDER: "k8s" })).toThrow("SANDBOX_PROVIDER");
});
