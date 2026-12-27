import { randomUUID } from "node:crypto";
import { QUEUES, type SyncJob } from "@forge/shared";
import { type Job, Worker } from "bullmq";
import { Redis } from "ioredis";
import { expect, it, onTestFinished, vi } from "vitest";
import { headOf, testConfig, uniqueContent } from "../helpers.ts";
import { createSession, startWithProject } from "./helpers.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

async function startWithSandbox(options: Partial<Parameters<typeof createSession>[1]> = {}) {
  const api = await startWithProject();
  const { app, ada, project } = api;
  const row = { projectId: project.id, userId: ada.userId, status: "READY", ...options } as const;
  const sandbox = await createSession(app, row);
  return {
    ...api,
    sandbox,
    save: async () => {
      const { id: baseSnapshotId } = await headOf(ada, project.id);
      const body = { path: "src/App.tsx", content: uniqueContent(), baseSnapshotId };
      return ada.send("PUT", `/api/projects/${project.id}/files`, body);
    },
    syncs: async () =>
      (await api.jobsOf(sandbox.id)).filter((job) => job.queueName === "sync").length,
  };
}

it("an edit is pushed to the live sandbox and counts as activity", async () => {
  const { save, syncs, session, sandbox } = await startWithSandbox();
  expect((await save()).statusCode).toBe(200);
  expect(await syncs()).toBe(1);
  const { expiresAt } = await session(sandbox.id);
  expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * MINUTE);
});

it("edits in quick succession share one push, because a push sends everything that changed", async () => {
  const { save, syncs } = await startWithSandbox();
  await save();
  await save();
  expect(await syncs()).toBe(1);
});

it("activity does not extend a sandbox past its maximum lifetime", async () => {
  const createdAt = new Date(Date.now() - 4 * HOUR + 10 * MINUTE);
  const { save, session, sandbox } = await startWithSandbox({ createdAt });
  await save();
  const { expiresAt } = await session(sandbox.id);
  expect(expiresAt.getTime()).toBe(createdAt.getTime() + 4 * HOUR);
});

it.each(["QUEUED", "INSTALLING", "STOPPED"] as const)(
  "an edit pushes nothing to a sandbox that is %s",
  async (status) => {
    const { save, syncs } = await startWithSandbox({ status });
    expect((await save()).statusCode).toBe(200);
    expect(await syncs()).toBe(0);
  },
);

it("edits made during a deploy are pushed when it is ready", async () => {
  const { save, syncs, report, sandbox } = await startWithSandbox({ status: "INSTALLING" });
  await save();
  await report(sandbox.id, { status: "READY" });
  expect(await syncs()).toBe(1);
});

it("a stale edit pushes nothing", async () => {
  const { ada, project, syncs, save } = await startWithSandbox({ status: "READY" });
  await save();
  const before = await syncs();
  const body = { path: "a.ts", content: "x", baseSnapshotId: project.headSnapshotId };
  expect((await ada.send("PUT", `/api/projects/${project.id}/files`, body)).statusCode).toBe(409);
  expect(await syncs()).toBe(before);
});

it("an edit is saved even when it cannot be pushed", async () => {
  const { app, ada, project, save } = await startWithSandbox();
  vi.spyOn(app.jobs, "sync").mockRejectedValue(new Error("Redis is down"));
  expect((await save()).statusCode).toBe(200);
  expect(await headOf(ada, project.id)).toMatchObject({ version: 2 });
});

it("an edit during a push causes one more push, after the first", async () => {
  const { app } = await startWithProject();
  const sessionId = randomUUID();
  const connection = new Redis(testConfig.redisUrl, { maxRetriesPerRequest: null });
  const release = Promise.withResolvers<undefined>();
  let [started, running, mostAtOnce] = [0, 0, 0];
  const worker = new Worker(
    QUEUES.sync,
    async (job: Job<SyncJob>) => {
      if (job.data.sessionId !== sessionId) return; // left by another test
      started += 1;
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      if (started === 1) await release.promise;
      running -= 1;
    },
    { connection, prefix: testConfig.queuePrefix, concurrency: 5 },
  );
  onTestFinished(async () => {
    release.resolve(undefined);
    await worker.close();
    connection.disconnect();
  });

  await app.jobs.sync({ sessionId });
  await vi.waitFor(() => { expect(started).toBe(1); }, 5000);
  for (let i = 0; i < 3; i++) await app.jobs.sync({ sessionId });
  release.resolve(undefined);
  await vi.waitFor(() => { expect(started).toBe(2); }, 5000);
  await new Promise((resolve) => setTimeout(resolve, 300)); // time for a third, if there were one
  expect({ started, mostAtOnce }).toEqual({ started: 2, mostAtOnce: 1 });
});

it("a restored version is pushed to the live sandbox", async () => {
  const { app, ada, project, save } = await startWithSandbox();
  await save();
  const push = vi.spyOn(app.sandboxes, "push");
  const { id: baseSnapshotId } = await headOf(ada, project.id);
  const url = `/api/projects/${project.id}/snapshots/${project.headSnapshotId}/restore`;
  expect((await ada.send("POST", url, { baseSnapshotId })).statusCode).toBe(201);
  expect(push).toHaveBeenCalledExactlyOnceWith(project.id);
});
