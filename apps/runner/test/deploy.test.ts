import { previewRouteKey, type DeployJob } from "@forge/shared";
import { expect, it } from "vitest";
import { createDeployer } from "../src/deploy.ts";
import { SandboxError, type SandboxSpec } from "../src/providers/types.ts";
import { createWorld } from "./fakes.ts";

const jobFor = (spec: SandboxSpec): DeployJob => ({
  ...spec,
  endsBy: new Date(Date.now() + 60_000).toISOString(),
});

it("reports each step, and publishes the route before it says ready", async () => {
  const { deps, fakeApi, fakeProvider, redis } = createWorld();
  const spec = fakeApi.addSession();
  const routesAtReady: (string | null)[] = [];
  const report = deps.api.report;
  deps.api.report = async (sessionId, input) => {
    if (input.status === "READY") {
      routesAtReady.push(await redis.get(previewRouteKey(spec.slug)));
    }
    return report(sessionId, input);
  };
  await createDeployer(deps)(jobFor(spec));

  expect(fakeApi.calls).toEqual(["PROVISIONING", "SYNCING", "INSTALLING", "READY"]);
  expect(fakeProvider.calls).toEqual([
    "destroy", "create", "sync", "install", "start", "waitUntilReady",
  ]);
  const { sessionId } = spec;
  const route = JSON.stringify({ sessionId, target: `http://${sessionId}:5173` });
  expect(routesAtReady).toEqual([route]);
  // In case nothing ever deletes it.
  const ttl = await redis.pttl(previewRouteKey(spec.slug));
  expect(ttl).toBeGreaterThan(0);
  expect(ttl).toBeLessThanOrEqual(60_000);
});

it.each([
  ["create", "PROVISION_FAILED"],
  ["sync", "PROVISION_FAILED"],
  ["install", "INSTALL_FAILED"],
  ["start", "START_FAILED"],
  ["waitUntilReady", "START_FAILED"],
] as const)("when %s fails, nothing is left and the session ends", async (step, code) => {
  const { deps, fakeApi, fakeProvider, routes } = createWorld();
  const spec = fakeApi.addSession();
  fakeProvider.failAt(step, code === "PROVISION_FAILED" ? new Error("x") : new SandboxError(code, "x"));
  await expect(createDeployer(deps)(jobFor(spec))).rejects.toThrow("x");
  expect(fakeProvider.existing.size).toBe(0);
  expect(await routes.get(spec.slug)).toBeUndefined();
  expect(fakeApi.sessionOf(spec.sessionId)).toMatchObject({ status: "FAILED", errorCode: code });
});

it("reports the end of what the app printed, as plain text", async () => {
  const { deps, fakeApi, fakeProvider } = createWorld();
  const spec = fakeApi.addSession();
  const output = `${"x".repeat(5000)}\u001b[31mE404\u001b[39m`;
  fakeProvider.failAt("install", new SandboxError("INSTALL_FAILED", "x", { output }));
  await expect(createDeployer(deps)(jobFor(spec))).rejects.toThrow("x");
  const reported = fakeApi.sessionOf(spec.sessionId).output;
  expect(reported).toHaveLength(4000);
  expect(reported?.endsWith("xE404")).toBe(true);
});

it("cleans up when the files cannot be downloaded", async () => {
  const { deps, fakeApi, fakeProvider } = createWorld();
  const spec = fakeApi.addSession();
  deps.api.files = () => Promise.reject(new SandboxError("PROJECT_TOO_LARGE", "x"));
  await expect(createDeployer(deps)(jobFor(spec))).rejects.toThrow("x");
  expect(fakeProvider.existing.size).toBe(0);
  expect(fakeApi.sessionOf(spec.sessionId).errorCode).toBe("PROJECT_TOO_LARGE");
});

it("still ends the session when the cleanup fails too", async () => {
  const { deps, fakeApi, fakeProvider } = createWorld();
  const spec = fakeApi.addSession();
  fakeProvider.failAt("install");
  fakeProvider.onStep("install", () => { fakeProvider.failAt("destroy"); });
  await expect(createDeployer(deps)(jobFor(spec))).rejects.toThrow("install failed");
  expect(fakeApi.sessionOf(spec.sessionId).status).toBe("FAILED");
});

it.each(["create", "sync", "install", "waitUntilReady"])(
  "stops and cleans up when a newer deploy replaces the session during %s",
  async (step) => {
    const { deps, fakeApi, fakeProvider, routes } = createWorld();
    const spec = fakeApi.addSession();
    fakeProvider.onStep(step, () => { fakeApi.stop(spec.sessionId); });
    await createDeployer(deps)(jobFor(spec)); // not an error
    expect(fakeProvider.existing.size).toBe(0);
    expect(await routes.get(spec.slug)).toBeUndefined();
    expect(fakeApi.sessionOf(spec.sessionId).status).toBe("STOPPED");
  },
);

it("does not touch a sandbox that is ready, if the job runs again", async () => {
  const { deps, fakeApi, fakeProvider } = createWorld();
  const spec = fakeApi.addSession("READY");
  await deps.provider.create(spec);
  await createDeployer(deps)(jobFor(spec));
  expect(fakeProvider.existing.size).toBe(1);
});
