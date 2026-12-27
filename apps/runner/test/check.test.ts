import { MAX_CHECK_OUTPUT, QUEUES } from "@forge/shared";
import { Queue } from "bullmq";
import { expect, it } from "vitest";
import { createChecker } from "../src/check.ts";
import { SandboxError } from "../src/providers/types.ts";
import { startRunner } from "../src/worker.ts";
import { createWorld, newQueuePrefix } from "./fakes.ts";

function start() {
  const world = createWorld();
  const { sessionId: checkId, slug } = world.fakeApi.addCheck();
  return { ...world, job: { checkId, slug }, check: createChecker(world.deps) };
}

it("builds the app in a sandbox of its own, and removes it", async () => {
  const { check, job, fakeApi, fakeProvider } = start();
  await check(job);
  expect(fakeProvider.calls).toEqual(["destroy", "create", "sync", "install", "build", "destroy"]);
  expect(fakeApi.checkResults).toEqual([{ status: "passed" }]);
  expect(fakeProvider.existing.size).toBe(0);
});

it("reports what a failed build printed", async () => {
  const { check, job, fakeApi, fakeProvider } = start();
  fakeProvider.buildOutput = "src/App.tsx(3,1): error TS2304";
  await check(job);
  expect(fakeApi.checkResults).toEqual([{ status: "failed", output: "src/App.tsx(3,1): error TS2304" }]);
  expect(fakeProvider.existing.size).toBe(0);
});

it("reports the end of a long output, without colours", async () => {
  const { check, job, fakeApi, fakeProvider } = start();
  fakeProvider.buildOutput = `${"x".repeat(MAX_CHECK_OUTPUT)}\u001b[31mthe end\u001b[39m`;
  await check(job);
  const [result] = fakeApi.checkResults;
  if (result?.status !== "failed") throw new Error("Not failed");
  expect(result.output).toMatch(/xthe end$/);
  expect(result.output.length).toBeLessThanOrEqual(MAX_CHECK_OUTPUT);
});

it("blames the app if npm install refuses its dependencies", async () => {
  const { check, job, fakeApi, fakeProvider } = start();
  fakeProvider.failAt("install", new SandboxError("INSTALL_FAILED", "x", { output: "E404 no-such-package" }));
  await check(job);
  expect(fakeApi.checkResults).toEqual([{ status: "failed", output: "E404 no-such-package" }]);
});

it.each(["create", "sync", "install", "build"])(
  "does not blame the app when %s breaks, and leaves nothing behind",
  async (step) => {
    const { check, job, fakeApi, fakeProvider } = start();
    fakeProvider.failAt(step);
    await expect(check(job)).rejects.toThrow(`${step} failed`);
    expect(fakeApi.checkResults).toEqual([{ status: "skipped" }]);
    expect(fakeProvider.existing.size).toBe(0);
  },
);

it("does nothing if nobody waits for the check any more", async () => {
  const { deps, fakeProvider, fakeApi } = createWorld();
  const { sessionId: checkId, slug } = fakeApi.addCheck();
  fakeApi.checks.clear();
  await createChecker(deps)({ checkId, slug });
  expect(fakeProvider.calls).toEqual([]);
});

it("removes the sandbox even if the result cannot be reported", async () => {
  const { check, job, deps, fakeProvider } = start();
  deps.api.reportCheck = () => Promise.reject(new Error("API down"));
  await expect(check(job)).rejects.toThrow("API down");
  expect(fakeProvider.existing.size).toBe(0);
});

it("runs from its own queue", async () => {
  const { deps, redis, job, fakeApi } = start();
  const queuePrefix = newQueuePrefix();
  const runner = await startRunner({ ...deps, redis, queuePrefix, concurrency: 1 });
  const queue = new Queue(QUEUES.check, { connection: redis, prefix: queuePrefix });
  try {
    await queue.add("check", job);
    await expect.poll(() => fakeApi.checkResults, { timeout: 5000 }).toEqual([{ status: "passed" }]);
  } finally {
    await runner.close();
    await queue.close();
  }
});
