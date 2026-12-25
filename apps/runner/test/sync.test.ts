import { expect, it } from "vitest";
import { createSyncer } from "../src/sync.ts";
import { createDockerHarness } from "./docker.ts";
import { createWorld } from "./fakes.ts";
import { APP, text } from "./provider-contract.ts";

const { provider, get } = createDockerHarness();

it("brings an edit to a running Docker sandbox", async () => {
  const { deps, fakeApi } = createWorld();
  const spec = fakeApi.addSession("READY");
  const { sessionId } = spec;
  const { target } = await provider.create(spec);
  await provider.sync(sessionId, { files: APP, deleted: [] });
  await provider.start(sessionId);
  await provider.waitUntilReady(sessionId);

  const changes = { files: [text("message.txt", "edited")], deleted: [] };
  fakeApi.pending.push({ snapshotId: "v2", changes });
  await createSyncer({ ...deps, provider })({ sessionId });
  expect(await get(sessionId, target)).toEqual({ status: 200, body: "edited" });
  expect(fakeApi.sessionOf(sessionId).synced).toBe("v2");
});

it("installs again only when the dependencies may have changed", async () => {
  const { deps, fakeApi, fakeProvider } = createWorld();
  const { sessionId } = fakeApi.addSession("READY");
  const sync = createSyncer(deps);
  const edit = (path: string) => ({ changes: { files: [text(path, "{}")], deleted: [] }, snapshotId: "v" });
  fakeApi.pending.push(edit("src/App.tsx"), edit("package.json"));
  await sync({ sessionId });
  expect(fakeProvider.calls).toEqual(["sync"]);
  await sync({ sessionId });
  expect(fakeProvider.calls).toEqual(["sync", "sync", "install"]);
});

it("does not report a push that failed, so that the next one includes it", async () => {
  const { deps, fakeApi, fakeProvider } = createWorld();
  const { sessionId } = fakeApi.addSession("READY");
  fakeApi.pending.push({ snapshotId: "v2", changes: { files: [text("a", "b")], deleted: [] } });
  fakeProvider.failAt("sync");
  await expect(createSyncer(deps)({ sessionId })).rejects.toThrow("sync failed");
  expect(fakeApi.sessionOf(sessionId).synced).toBeUndefined();
});

it("does nothing when there is nothing to push, or the session is over", async () => {
  const { deps, fakeApi, fakeProvider } = createWorld();
  const { sessionId } = fakeApi.addSession("READY");
  await createSyncer(deps)({ sessionId });
  fakeApi.stop(sessionId);
  await createSyncer(deps)({ sessionId });
  expect(fakeProvider.calls).toEqual([]);
});
