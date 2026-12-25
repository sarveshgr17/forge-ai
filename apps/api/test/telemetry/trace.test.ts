import { startTracing } from "@forge/telemetry";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { expect, it, onTestFinished } from "vitest";
import { chat, startWorkspace } from "../ai/helpers.ts";
import { reply, scriptedModel } from "../ai/model.ts";
import { startWithProject } from "../deploy/helpers.ts";
import { INTERNAL_TOKEN } from "../helpers.ts";

function record() {
  const exporter = new InMemorySpanExporter();
  const tracing = startTracing("api", { exporter });
  onTestFinished(() => tracing.shutdown());
  return async () => {
    await tracing.flush();
    return exporter.getFinishedSpans();
  };
}
const DEPLOY = "POST /api/projects/:projectId/deploy";
const STATUS = "POST /internal/sandboxes/:sessionId/status";

// The runner's half of this trace is in apps/runner/test/trace.test.ts.
it("a deploy's job carries the trace of its request, and the runner's calls continue it", async () => {
  const spans = record();
  const { ada, project, deploy, jobsOf, internal } = await startWithProject();
  const session = await deploy(ada, project.id);
  const request = (await spans()).find(({ name }) => name === DEPLOY);
  const traceId = request?.spanContext().traceId ?? "none";
  expect(request?.attributes).toEqual({
    "http.request.method": "POST",
    "http.route": "/api/projects/:projectId/deploy",
    "http.response.status_code": 202,
  });

  const job = (await jobsOf(session.id)).find(({ name }) => name === "deploy");
  const { trace } = job?.data as { trace?: { traceparent: string } };
  expect(trace?.traceparent).toContain(traceId);

  await internal.inject({
    method: "POST",
    url: `/internal/sandboxes/${session.id}/status`,
    headers: { authorization: `Bearer ${INTERNAL_TOKEN}`, ...trace },
    payload: { status: "PROVISIONING" },
  });
  const call = (await spans()).find(({ name }) => name === STATUS);
  expect(call?.spanContext().traceId).toBe(traceId);
});

it("an AI turn is part of its request, and holds nothing that was written", async () => {
  const spans = record();
  const { ada, project } = await startWorkspace(scriptedModel(reply("a private answer")));
  await chat(ada, project.id, "a private question");
  const all = await spans();
  const turn = all.find(({ name }) => name === "ai turn");
  const request = all.find(({ name }) => name.endsWith("/chat/stream"));
  expect(turn?.parentSpanContext?.spanId).toBe(request?.spanContext().spanId);
  expect(turn?.attributes).toMatchObject({ "gen_ai.request.model": "scripted", "forge.outcome": "completed" });
  const everything = JSON.stringify(all.map(({ name, attributes, events }) => ({ name, attributes, events })));
  expect(everything).not.toMatch(/private/);
  for (const id of [project.id, ada.userId, ada.email]) expect(everything).not.toContain(id);
});

it("the public API does not let callers choose their trace, and does not trace health checks", async () => {
  const spans = record();
  const { app } = await startWithProject();
  const traceId = "0af7651916cd43dd8448eb211c80319c";
  await app.inject({ url: "/nope", headers: { traceparent: `00-${traceId}-b7ad6b7169203331-01` } });
  await app.inject("/health");
  const all = await spans();
  expect(all.map(({ name }) => name)).toContain("GET unmatched");
  expect(all.map(({ name }) => name).join()).not.toContain("/health");
  expect(all.some((span) => span.spanContext().traceId === traceId)).toBe(false);
});
