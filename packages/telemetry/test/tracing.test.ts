import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { context, SpanStatusCode, trace } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { afterEach, describe, expect, it } from "vitest";
import { carrierOf, inSpan, startTracing, type Tracing } from "../src/index.ts";

let tracing: Tracing | undefined;
afterEach(async () => { await tracing?.shutdown(); });

const start = () => {
  const exporter = new InMemorySpanExporter();
  tracing = startTracing("test", { exporter });
  const flush = async () => {
    await tracing?.flush();
    return exporter.getFinishedSpans();
  };
  return { flush };
};

describe("inSpan", () => {
  it("nests spans across awaits, and returns the result", async () => {
    const { flush } = start();
    const result = await inSpan("outer", {}, async () => {
      await Promise.resolve();
      return inSpan("inner", { attributes: { step: "one" } }, () => Promise.resolve(42));
    });
    expect(result).toBe(42);
    const [inner, outer] = await flush();
    expect(inner).toMatchObject({ name: "inner", attributes: { step: "one" } });
    expect(inner?.spanContext().traceId).toBe(outer?.spanContext().traceId);
    expect(inner?.parentSpanContext?.spanId).toBe(outer?.spanContext().spanId);
  });

  it("marks a failure by its type, without the message, which may hold a user's data", async () => {
    const { flush } = start();
    const failing = inSpan("fails", {}, () => Promise.reject(new TypeError("secret")));
    await expect(failing).rejects.toThrow("secret");
    const [span] = await flush();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes).toEqual({ "error.type": "TypeError" });
    expect(JSON.stringify([span?.events, span?.status])).not.toContain("secret");
  });

  it("continues a trace that another process has started", async () => {
    const { flush } = start();
    const carrier = await inSpan("here", {}, () => Promise.resolve(carrierOf()));
    expect(carrier).toEqual({ traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/) as string });
    await inSpan("there", { parent: carrier }, () => Promise.resolve());
    const [here, there] = await flush();
    expect(there?.parentSpanContext?.spanId).toBe(here?.spanContext().spanId);
    expect(there?.spanContext().traceId).toBe(here?.spanContext().traceId);
  });
});

it("without an endpoint nothing is recorded, and there is nothing to pass on", async () => {
  tracing = startTracing("test", { endpoint: "" });
  await inSpan("quiet", {}, () => {
    expect(trace.getSpan(context.active())?.isRecording() ?? false).toBe(false);
    expect(carrierOf()).toBeUndefined();
    return Promise.resolve();
  });
});

it("sends spans to the collector, with the name of the service", async () => {
  const bodies: string[] = [];
  const urls: string[] = [];
  const collector = createServer((request, response) => {
    urls.push(request.url ?? "");
    request.setEncoding("utf8").on("data", (chunk: string) => bodies.push(chunk));
    request.on("end", () => response.end("{}"));
  });
  await new Promise<void>((resolve) => { collector.listen(0, "127.0.0.1", resolve); });
  const { port } = collector.address() as AddressInfo;
  tracing = startTracing("forge-test", { endpoint: `http://127.0.0.1:${String(port)}` });
  await inSpan("sent", {}, () => Promise.resolve());
  await tracing.shutdown();
  collector.close();
  expect(urls).toEqual(["/v1/traces"]);
  expect(bodies.join("")).toContain("forge-test");
  expect(bodies.join("")).toContain('"sent"');
});

it("shuts down soon even if the collector never answers", async () => {
  const collector = createServer(() => undefined);
  await new Promise<void>((resolve) => { collector.listen(0, "127.0.0.1", resolve); });
  const { port } = collector.address() as AddressInfo;
  tracing = startTracing("test", { endpoint: `http://127.0.0.1:${String(port)}` });
  await inSpan("lost", {}, () => Promise.resolve());
  const began = Date.now();
  await tracing.shutdown();
  collector.closeAllConnections();
  collector.close();
  expect(Date.now() - began).toBeLessThan(2000);
});
