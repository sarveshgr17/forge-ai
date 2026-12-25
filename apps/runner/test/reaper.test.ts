import { QUEUES, type SandboxJob } from "@forge/shared";
import { Queue } from "bullmq";
import { expect, it, onTestFinished, vi } from "vitest";
import { createReconciler } from "../src/reconcile.ts";
import { startRunner } from "../src/worker.ts";
import { createDockerHarness } from "./docker.ts";
import { createWorld, newQueuePrefix } from "./fakes.ts";
import { newSpec } from "./provider-contract.ts";

const harness = createDockerHarness();
const WAIT = { timeout: 20_000, interval: 50 };

/** A world whose workers run, with a session that is ready and will expire. */
async function start(ttlMs: number, provider?: typeof harness.provider) {
  const world = createWorld();
  if (provider) world.deps.provider = provider;
  const { deps, fakeApi, redis, routes } = world;
  const queuePrefix = newQueuePrefix();
  const runner = await startRunner({ ...deps, redis, queuePrefix, concurrency: 1 });
  onTestFinished(() => runner.close());
  const reaps = new Queue<SandboxJob>(QUEUES.reap, { connection: redis, prefix: queuePrefix });
  onTestFinished(() => reaps.close());

  const spec = fakeApi.addSession("READY", ttlMs);
  const { target } = await deps.provider.create(spec);
  await routes.set(spec.slug, { sessionId: spec.sessionId, target }, new Date(Date.now() + 60_000));
  return {
    ...world,
    spec,
    session: fakeApi.sessionOf(spec.sessionId),
    reapIn: (delay: number) => reaps.add("reap", spec, { delay, attempts: 5, backoff: 50 }),
  };
}

it("removes an expired Docker sandbox and its route, and marks the session EXPIRED", async () => {
  const { spec, session, routes, reapIn } = await start(1000, harness.provider);
  await reapIn(1000);
  expect(await harness.leftovers(spec.sessionId)).not.toEqual([]);
  expect(await routes.get(spec.slug)).toBeDefined();

  await vi.waitFor(async () => {
    expect(await harness.leftovers(spec.sessionId)).toEqual([]);
  }, WAIT);
  expect(await routes.get(spec.slug)).toBeUndefined();
  expect(session.status).toBe("EXPIRED");
});

it("waits longer when activity has extended the sandbox", async () => {
  const { session, routes, spec, reapIn, fakeProvider } = await start(1500);
  await reapIn(100);
  await vi.waitFor(async () => { expect(await routes.get(spec.slug)).toBeUndefined(); }, WAIT);
  await vi.waitFor(() => { expect(fakeProvider.existing.size).toBe(0); }, WAIT);
  expect(Date.now()).toBeGreaterThanOrEqual(session.expiresAt);
  expect(session.status).toBe("EXPIRED");
});

it("removes a sandbox at once if its session is already over", async () => {
  const { fakeApi, spec, fakeProvider, session, reapIn } = await start(60_000);
  fakeApi.stop(spec.sessionId);
  await reapIn(0);
  await vi.waitFor(() => { expect(fakeProvider.existing.size).toBe(0); }, WAIT);
  expect(session.status).toBe("STOPPED");
});

it("tries again when the sandbox could not be removed", async () => {
  const { fakeProvider, reapIn, routes, spec } = await start(0);
  fakeProvider.failAt("destroy");
  await reapIn(0);
  await vi.waitFor(() => { expect(fakeProvider.calls).toContain("destroy"); }, WAIT);
  // Nobody is sent to a sandbox that is half gone.
  expect(await routes.get(spec.slug)).toBeUndefined();
  expect(fakeProvider.existing.size).toBe(1);
  fakeProvider.recover();
  await vi.waitFor(() => { expect(fakeProvider.existing.size).toBe(0); }, WAIT);
});

it("reconciling removes sandboxes without a session, and leaves the others", async () => {
  const { deps, fakeApi, routes } = createWorld();
  deps.provider = harness.provider;
  const live = fakeApi.addSession("READY");
  const orphan = newSpec();
  await Promise.all([harness.provider.create(live), harness.provider.create(orphan)]);
  const { sessionId } = orphan;
  await routes.set(orphan.slug, { sessionId, target: "http://x" }, new Date(Date.now() + 60_000));

  await createReconciler(deps)();
  expect(await harness.leftovers(sessionId)).toEqual([]);
  expect(await routes.get(orphan.slug)).toBeUndefined();
  expect(await harness.leftovers(live.sessionId)).not.toEqual([]);
});

it("reconciling removes the others when one of them cannot be removed", async () => {
  const { deps, fakeProvider } = createWorld();
  const [stuck, orphan] = [newSpec(), newSpec()];
  await deps.provider.create(stuck);
  await deps.provider.create(orphan);
  const destroy = deps.provider.destroy;
  deps.provider.destroy = (id) =>
    id === stuck.sessionId ? Promise.reject(new Error("stuck")) : destroy(id);
  await expect(createReconciler(deps)()).rejects.toThrow();
  expect([...fakeProvider.existing.keys()]).toEqual([stuck.sessionId]);
});

it("the runner reconciles by itself when it starts", async () => {
  const world = createWorld();
  await world.deps.provider.create(newSpec());
  const queuePrefix = newQueuePrefix();
  const { redis, deps, fakeProvider } = world;
  const runner = await startRunner({ ...deps, redis, queuePrefix, concurrency: 1 });
  onTestFinished(() => runner.close());
  await vi.waitFor(() => { expect(fakeProvider.existing.size).toBe(0); }, WAIT);
});
