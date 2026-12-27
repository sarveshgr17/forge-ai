import { randomUUID } from "node:crypto";
import { checkFilesSchema, type CheckJob, QUEUES } from "@forge/shared";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { expect, it, onTestFinished } from "vitest";
import { INTERNAL_TOKEN, type Method, testConfig, uniqueContent } from "../helpers.ts";
import { startDeployApi } from "./helpers.ts";

const headers = { authorization: `Bearer ${INTERNAL_TOKEN}` };

/** A check that waits for the runner, which is this test. */
async function start() {
  const { app, internal } = await startDeployApi();
  const content = uniqueContent();
  const { sha256, sizeBytes } = await app.blobs.put(content);
  const queue = new Queue<CheckJob>(QUEUES.check, {
    connection: new Redis(testConfig.redisUrl, { maxRetriesPerRequest: null }),
    prefix: testConfig.queuePrefix,
  });
  onTestFinished(() => queue.close());
  const controller = new AbortController();
  onTestFinished(() => { controller.abort(); });
  const known = new Set((await queue.getJobs()).map(({ id }) => id));
  const result = app.checks.run([{ path: "a.ts", sha256, sizeBytes }], controller.signal, 10_000);
  const job = await expect
    .poll(async () => (await queue.getJobs()).find(({ id }) => !known.has(id)), { timeout: 5000 })
    .toBeDefined()
    .then(async () => (await queue.getJobs()).find(({ id }) => !known.has(id)));
  const checkId = job?.data.checkId ?? "";
  const call = (method: Method, url: string, payload?: object, auth: Record<string, string> = headers) =>
    internal.inject({ method, url: `/internal${url}`, headers: auth, ...(payload && { payload }) });
  return { app, call, checkId, content, result, controller };
}

it("gives the runner the files, and the caller the runner's result", async () => {
  const { call, checkId, content, result } = await start();
  const { files } = checkFilesSchema.parse((await call("GET", `/checks/${checkId}/files`)).json());
  expect(files.map(({ path }) => path)).toEqual(["a.ts"]);
  expect(await (await fetch(files[0]?.url ?? "")).text()).toBe(content);
  const output = "error \u0000 text";
  const response = await call("POST", `/checks/${checkId}/result`, { status: "failed", output });
  expect(response.statusCode).toBe(204);
  expect(await result).toEqual({ status: "failed", output: "error  text" });
});

it("is over once it has a result, or nobody waits for it", async () => {
  const first = await start();
  await first.call("POST", `/checks/${first.checkId}/result`, { status: "passed" });
  await first.result;
  const second = await start();
  second.controller.abort();
  expect(await second.result).toEqual({ status: "skipped" });
  for (const { call, checkId } of [first, second]) {
    expect((await call("GET", `/checks/${checkId}/files`)).statusCode).toBe(404);
    expect((await call("POST", `/checks/${checkId}/result`, { status: "passed" })).statusCode).toBe(404);
  }
});

it("needs the runner's token", async () => {
  const { app, call, checkId } = await start();
  for (const [method, url, body] of [
    ["GET", `/checks/${checkId}/files`, undefined],
    ["POST", `/checks/${checkId}/result`, { status: "passed" }],
  ] as const) {
    expect((await call(method, url, body, {})).statusCode).toBe(401);
    const response = await app.inject({ method, url: `/internal${url}`, headers, ...(body && { payload: body }) });
    expect(response.statusCode).toBe(404);
  }
});

it("refuses a result that makes no sense", async () => {
  const { call, checkId } = await start();
  expect((await call("POST", `/checks/${checkId}/result`, { status: "failed" })).statusCode).toBe(400);
  expect((await call("GET", "/checks/nonsense/files")).statusCode).toBe(404);
});

it("keeps its sandbox from being removed as an orphan, until it is over", async () => {
  const { call, checkId, controller, result } = await start();
  const unknown = randomUUID();
  const over = async () =>
    (await call("POST", "/sandboxes/reconcile", { sessionIds: [checkId, unknown] })).json<{ over: string[] }>().over;
  expect(await over()).toEqual([unknown]);
  controller.abort();
  await result;
  expect(await over()).toEqual([checkId, unknown]);
});
