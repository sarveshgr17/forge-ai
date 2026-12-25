import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { acquireGenerationLock, LOCK_TTL_MS } from "../../src/modules/ai/lock.ts";
import { lockProject } from "../../src/modules/projects/lock.ts";
import { commitSnapshot } from "../../src/modules/snapshots/commit.ts";
import { errorCode, headOf, startApp, uniqueContent } from "../helpers.ts";
import { chat, chatUrl, openChat, recordOf, startWorkspace } from "./helpers.ts";
import { callTools, finish, gate, reply, scriptedModel, text, write } from "./model.ts";

/** A model that says "Wait", and goes on once `open` is called. */
function pausingModel() {
  const paused = gate();
  const model = scriptedModel(
    async function* () {
      yield* text("Wait");
      await paused.opened;
      yield write("ai.ts", "x");
      yield finish("tool-calls");
    },
    reply(),
  );
  return { model, open: paused.open };
}

describe("while a turn is running", () => {
  it("another turn, a manual edit and a restore get 409, and work again afterwards", async () => {
    const { model, open } = pausingModel();
    const workspace = await startWorkspace(model);
    const { ada, project } = workspace;
    const stream = await openChat(workspace);
    await stream.until(({ event }) => event === "message");

    const files = `/api/projects/${project.id}/files`;
    const restore = `/api/projects/${project.id}/snapshots/${project.headSnapshotId}/restore`;
    const edit = (baseSnapshotId: string) => ({ path: "me.ts", content: uniqueContent(), baseSnapshotId });
    for (const response of [
      await ada.send("POST", chatUrl(project.id), { message: "Me too" }),
      await ada.send("PUT", files, edit(project.headSnapshotId)),
      await ada.send("POST", restore, { baseSnapshotId: project.headSnapshotId }),
    ]) {
      expect([response.statusCode, errorCode(response)]).toEqual([409, "GENERATION_IN_PROGRESS"]);
    }
    expect((await recordOf(workspace)).usage).toHaveLength(1);
    expect((await ada.send("GET", files)).statusCode).toBe(200);

    open();
    await stream.until(({ event }) => event === "snapshot");
    // The project is free by the time the client hears of the snapshot.
    const { id, version } = await headOf(ada, project.id);
    expect(version).toBe(2);
    expect((await ada.send("PUT", files, edit(id))).statusCode).toBe(200);
    const head = await headOf(ada, project.id);
    expect((await ada.send("POST", restore, { baseSnapshotId: head.id })).statusCode).toBe(201);
  });

  it("other projects are not affected", async () => {
    const { model, open } = pausingModel();
    const workspace = await startWorkspace(model);
    const { ada } = workspace;
    const stream = await openChat(workspace);
    await stream.until(({ event }) => event === "message");
    const other = (await ada.send("POST", "/api/projects", { name: "y" })).json<{ id: string }>();
    expect((await chat(ada, other.id)).at(0)?.event).toBe("message");
    open();
    await stream.ended;
  });

  it("exactly one of several turns started at once runs", async () => {
    const { model, open } = pausingModel();
    const { ada, project } = await startWorkspace(model);
    const requests = Array.from({ length: 5 }, () =>
      ada.send("POST", chatUrl(project.id), { message: "Go" }).then((response) => {
        // The four refusals come first, because the winner is waiting.
        if (response.statusCode === 409) refused++;
        if (refused === 4) open();
        return response.statusCode;
      }),
    );
    let refused = 0;
    expect((await Promise.all(requests)).sort()).toEqual([200, 409, 409, 409, 409]);
  });
});

it("a turn builds on an edit that was being committed when it began", async () => {
  const model = scriptedModel(callTools([write("ai.ts", uniqueContent())]), reply());
  const { app, ada, project } = await startWorkspace(model);
  const { files } = await headOf(ada, project.id);
  const { sha256, sizeBytes } = await app.blobs.put(uniqueContent());
  const [locked, holding] = [gate(), gate()];
  const edit = app.prisma.$transaction(async (tx) => {
    await lockProject(tx, project.id);
    locked.open();
    await holding.opened;
    return commitSnapshot(tx, {
      projectId: project.id,
      baseSnapshotId: project.headSnapshotId,
      source: "MANUAL",
      authorId: ada.userId,
      files: [...files, { path: "me.ts", sha256, sizeBytes }],
    });
  });
  await locked.opened;
  const turn = chat(ada, project.id);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(model.doStreamCalls).toHaveLength(0);
  holding.open();
  await edit;
  expect((await turn).at(-1)).toMatchObject({ event: "snapshot", data: { version: 3 } });
  const paths = (await headOf(ada, project.id)).files.map(({ path }) => path);
  expect(paths).toEqual(expect.arrayContaining(["me.ts", "ai.ts"]));
});

describe("acquireGenerationLock", () => {
  it("expires by itself, so that a crash does not block the project for long", async () => {
    const { redis } = await startApp();
    const projectId = randomUUID();
    const lock = await acquireGenerationLock(redis, projectId, () => undefined);
    const ttl = await redis.pttl(`forge:generation:${projectId}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(LOCK_TTL_MS);
    await lock.release();
    expect(await redis.exists(`forge:generation:${projectId}`)).toBe(0);
  });

  it("notices when it lost the lock, and does not release someone else's", async () => {
    const { redis } = await startApp();
    const projectId = randomUUID();
    const key = `forge:generation:${projectId}`;
    const onLost = vi.fn();
    const lock = await acquireGenerationLock(redis, projectId, onLost, 20);
    await vi.waitFor(async () => { expect(await redis.pttl(key)).toBeGreaterThan(0); });
    expect(onLost).not.toHaveBeenCalled();
    await redis.set(key, "someone else");
    await vi.waitFor(() => { expect(onLost).toHaveBeenCalledOnce(); }, 5000);
    await lock.release();
    expect(await redis.get(key)).toBe("someone else");
    await redis.del(key);
  });
});
