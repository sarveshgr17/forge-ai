import { startTracing } from "@forge/telemetry";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { expect, it, onTestFinished, vi } from "vitest";
import { outcomeOf, startProxy } from "./helpers.ts";

it("counts requests by what they were, without saying whose preview", async () => {
  const { send, signIn, slug, sessionId, proxy } = await startProxy({
    handler: (request, response) => { response.writeHead(request.url === "/x" ? 404 : 200).end(); },
  });
  await send("/");
  const cookie = await signIn();
  await send("/", { headers: { cookie } });
  await send("/x", { headers: { cookie } });
  await send("/health", { host: "127.0.0.1" });
  const body = await proxy.metrics.metrics();
  const count = "forge_preview_request_duration_seconds_count";
  expect(body).toContain(`${count}{kind="proxy",status="401"} 1`);
  expect(body).toContain(`${count}{kind="proxy",status="303"} 1`);
  expect(body).toContain(`${count}{kind="app",status="200"} 1`);
  expect(body).toContain(`${count}{kind="app",status="404"} 1`);
  expect(body).not.toContain('kind="proxy",status="200"'); // the health check
  expect(body).not.toContain(slug);
  expect(body).not.toContain(sessionId);
});

it("knows how many WebSockets are open", async () => {
  const { connect, signIn, proxy } = await startProxy();
  const ws = connect("/", { cookie: await signIn() });
  await outcomeOf(ws);
  expect(await proxy.metrics.metrics()).toContain("forge_preview_websockets 1");
  ws.close();
  await vi.waitFor(async () => {
    expect(await proxy.metrics.metrics()).toContain("forge_preview_websockets 0");
  });
});

it("does not show metrics to browsers, sandboxes or anyone else on its public port", async () => {
  const { send, signIn, seen } = await startProxy();
  expect((await send("/metrics", { host: "127.0.0.1" })).status).toBe(404);
  // On a preview it is just a path of the app.
  await send("/metrics", { headers: { cookie: await signIn() } });
  expect(seen.map(({ url }) => url)).toEqual(["/metrics"]);
});

it("traces requests without the slug, and gives apps no trace of ours", async () => {
  const exporter = new InMemorySpanExporter();
  const tracing = startTracing("proxy", { exporter });
  onTestFinished(() => tracing.shutdown());
  const { send, signIn, seen, slug } = await startProxy();
  await send("/some/path?secret=1", { headers: { cookie: await signIn() } });
  await tracing.flush();
  const spans = exporter.getFinishedSpans();
  expect(spans.map(({ name }) => name)).toEqual(["preview proxy", "preview app"]);
  const text = JSON.stringify(spans.map(({ name, attributes }) => ({ name, attributes })));
  expect(text).not.toMatch(new RegExp(`${slug}|secret|some`));
  expect(seen.map(({ url }) => url)).toEqual(["/some/path?secret=1"]);
  expect(seen[0]?.headers.traceparent).toBeUndefined();
});
