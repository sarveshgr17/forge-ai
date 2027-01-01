import { randomUUID } from "node:crypto";
import { previewRouteKey, type DeployJob } from "@forge/shared";
import { expect, it } from "vitest";
import { createDeployer } from "../src/deploy.ts";
import { SandboxError, type SandboxSpec } from "../src/providers/types.ts";
import { createReconciler } from "../src/reconcile.ts";
import { createWorld } from "./fakes.ts";
import { text } from "./provider-contract.ts";

const jobFor = (spec: SandboxSpec): DeployJob & { jobId: string } => ({
  jobId: randomUUID(),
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

/** A session that was ready, and is to be deployed again. */
async function startReused() {
  const world = createWorld();
  const spec = world.fakeApi.addSession();
  await world.deps.provider.create(spec);
  world.fakeProvider.calls.length = 0;
  const target = `http://${spec.sessionId}:5173`;
  await world.routes.set(spec.slug, { sessionId: spec.sessionId, target }, new Date(Date.now() + 60_000));
  const run = () => createDeployer(world.deps)({ ...jobFor(spec), reuse: true });
  return { ...world, spec, run };
}

it("deploys again in the sandbox that is there, with what changed", async () => {
  const { fakeApi, fakeProvider, routes, spec, run } = await startReused();
  fakeApi.pending.push({ snapshotId: "v2", changes: { files: [text("src/App.tsx", "x")], deleted: [] } });
  await run();
  expect(fakeProvider.calls).toEqual(["sync", "stop", "start", "waitUntilReady"]);
  expect(fakeApi.calls).toEqual(["SYNCING", "READY"]);
  expect(fakeApi.sessionOf(spec.sessionId)).toMatchObject({ status: "READY", synced: "v2" });
  expect(await routes.get(spec.slug)).toBeDefined();
});

it.each(["sync", "stop", "waitUntilReady"])("makes a new sandbox if %s fails in the old one", async (step) => {
  const { fakeApi, fakeProvider, spec, run } = await startReused();
  fakeApi.pending.push({ snapshotId: "v2", changes: { files: [text("a", "x")], deleted: [] } });
  fakeProvider.failAt(step);
  fakeProvider.onStep("destroy", () => { fakeProvider.recover(); });
  await run();
  expect(fakeProvider.calls.slice(-6)).toEqual([
    "destroy", "create", "sync", "install", "start", "waitUntilReady",
  ]);
  expect(fakeApi.sessionOf(spec.sessionId).status).toBe("READY");
});

it("makes a new sandbox if the old one has no route any more", async () => {
  const { fakeProvider, routes, spec, run } = await startReused();
  await routes.delete(spec.slug, spec.sessionId);
  await run();
  expect(fakeProvider.calls).toContain("create");
});

it("cleans up when the user stops the preview during a restart", async () => {
  const { fakeApi, fakeProvider, routes, spec, run } = await startReused();
  fakeProvider.onStep("start", () => { fakeApi.stop(spec.sessionId); });
  await run();
  expect(fakeProvider.existing.size).toBe(0);
  expect(await routes.get(spec.slug)).toBeUndefined();
});

it.each([false, true])("retries READY alone after a reporting failure (lost reply: %s)", async (lostReply) => {
  const { deps, fakeApi, fakeProvider, routes } = createWorld();
  const spec = fakeApi.addSession();
  const report = deps.api.report;
  let attempts = 0;
  deps.api.report = async (id, input) => {
    if (input.status === "READY" && ++attempts === 1) {
      if (lostReply) await report(id, input);
      throw new Error("disconnected");
    }
    return report(id, input);
  };
  await createDeployer(deps)(jobFor(spec));
  expect(attempts).toBe(2);
  expect(fakeApi.sessionOf(spec.sessionId).status).toBe("READY");
  expect(fakeProvider.calls).toEqual(["destroy", "create", "sync", "install", "start", "waitUntilReady"]);
  expect(await routes.get(spec.slug)).toBeDefined();
});

it("recovers a reused sandbox on reconciliation after READY retries run out", async () => {
  const { deps, fakeApi, fakeProvider, routes, spec, run } = await startReused();
  const report = deps.api.report;
  deps.api.report = async (sessionId, input) => {
    if (input.status === "READY") throw new Error("API 503");
    return report(sessionId, input);
  };
  await expect(run()).rejects.toThrow("API 503");
  expect(fakeProvider.existing.has(spec.sessionId)).toBe(true);
  expect(await routes.get(spec.slug)).toBeDefined();
  expect(fakeApi.sessionOf(spec.sessionId).status).toBe("SYNCING");
  deps.api.report = report;
  const reconcile = createReconciler(deps);
  await reconcile();
  await reconcile();
  expect(fakeApi.sessionOf(spec.sessionId).status).toBe("READY");
  expect(fakeApi.calls).toEqual(["SYNCING", "READY"]);
  expect(fakeProvider.calls).toEqual(["stop", "start", "waitUntilReady"]);
});
