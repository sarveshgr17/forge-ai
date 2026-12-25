import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type DeployJob, QUEUES, type SyncJob } from "@forge/shared";
import { inSpan, startTracing } from "@forge/telemetry";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { Queue } from "bullmq";
import { expect, it, onTestFinished, vi } from "vitest";
import { createInternalApi } from "../src/api.ts";
import { SandboxError } from "../src/providers/types.ts";
import { createMetrics } from "../src/telemetry.ts";
import { startRunner } from "../src/worker.ts";
import { createWorld, newQueuePrefix } from "./fakes.ts";

const TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const trace = { traceparent: `00-${TRACE_ID}-b7ad6b7169203331-01` };

async function start() {
  const exporter = new InMemorySpanExporter();
  const tracing = startTracing("runner", { exporter });
  onTestFinished(() => tracing.shutdown());
  const world = createWorld();
  const { redis, deps } = world;
  const queuePrefix = newQueuePrefix();
  const metrics = createMetrics();
  const runner = await startRunner({ ...deps, redis, queuePrefix, concurrency: 1, metrics });
  onTestFinished(() => runner.close());
  const open = (name: string) => {
    const queue = new Queue(name, { connection: redis, prefix: queuePrefix });
    onTestFinished(() => queue.close());
    return queue;
  };
  const spans = async () => {
    await tracing.flush();
    return exporter.getFinishedSpans();
  };
  return { ...world, deploys: open(QUEUES.deploy), syncs: open(QUEUES.sync), metrics, spans };
}
const jobFor = (spec: { sessionId: string; slug: string }): DeployJob => ({
  ...spec, trace, endsBy: new Date(Date.now() + 60_000).toISOString(),
});

// The API's half is in apps/api/test/telemetry/trace.test.ts.
it("a deploy continues the trace of its request, with a span for each step", async () => {
  const { deploys, fakeApi, spans, metrics } = await start();
  const spec = fakeApi.addSession();
  await deploys.add("deploy", jobFor(spec));
  await vi.waitFor(async () => {
    expect((await spans()).map(({ name }) => name)).toContain("deploy job");
  }, 5000);
  const all = (await spans()).filter((span) => span.spanContext().traceId === TRACE_ID);
  expect(all.map(({ name }) => name)).toEqual([
    "sandbox create", "sandbox sync", "sandbox install", "sandbox start", "sandbox wait", "deploy job",
  ]);
  const job = all.at(-1);
  expect(all.slice(0, -1).every((span) => span.parentSpanContext?.spanId === job?.spanContext().spanId)).toBe(true);
  const text = JSON.stringify(all.map(({ name, attributes }) => ({ name, attributes })));
  expect(text).not.toContain(spec.slug);

  const body = await metrics.registry.metrics();
  expect(body).toContain('forge_runner_jobs_total{queue="deploy",outcome="completed"} 1');
  expect(body).toContain('forge_deploy_step_duration_seconds_count{step="install"} 1');
  expect(body).not.toContain(spec.slug);
  expect(body).not.toContain(spec.sessionId);
});

it("counts a deploy that fails, and marks the step that did", async () => {
  const { deploys, fakeApi, fakeProvider, spans, metrics } = await start();
  fakeProvider.failAt("install", new SandboxError("INSTALL_FAILED", "npm said something private"));
  await deploys.add("deploy", jobFor(fakeApi.addSession()));
  await vi.waitFor(async () => {
    expect(await metrics.registry.metrics()).toContain('{queue="deploy",outcome="failed"} 1');
  }, 5000);
  const install = (await spans()).find(({ name }) => name === "sandbox install");
  expect(install?.attributes).toEqual({ "error.type": "SandboxError" });
});

it("an edit's push continues its trace too", async () => {
  const { syncs, fakeApi, spans } = await start();
  const { sessionId } = fakeApi.addSession("READY");
  await syncs.add("sync", { sessionId, trace } satisfies SyncJob);
  await vi.waitFor(async () => {
    const sync = (await spans()).find(({ name }) => name === "sync job");
    expect(sync?.spanContext().traceId).toBe(TRACE_ID);
  }, 5000);
});

it("tells the API which trace a call belongs to, but not storage", async () => {
  const { spans } = await start();
  const seen = new Map<string, string | undefined>();
  const server = createServer((request, response) => {
    seen.set(request.url ?? "", request.headers.traceparent as string | undefined);
    const files = [{ path: "a", sha256: "0".repeat(64), sizeBytes: 1, url: `${url}/blob` }];
    response.end(JSON.stringify({ snapshotId: crypto.randomUUID(), files, deleted: [] }));
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  onTestFinished(() => { server.close(); });
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const api = createInternalApi({ url, token: "t".repeat(32), retryDelayMs: 1 });
  await inSpan("caller", { parent: trace }, () => api.files("x")).catch(() => undefined); // wrong hash
  await spans();
  expect(seen.get("/internal/sandboxes/x/files")).toContain(TRACE_ID);
  expect(seen.has("/blob")).toBe(true);
  expect(seen.get("/blob")).toBeUndefined();
});
