import {
  type Attributes,
  context,
  propagation,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  AlwaysOnSampler,
  BatchSpanProcessor,
  ParentBasedSampler,
  type SpanExporter,
  TraceIdRatioBasedSampler,
  TracerProvider,
} from "@opentelemetry/sdk-trace";

export { type Span, SpanKind } from "@opentelemetry/api";

/** Spans that are still unsent when we stop are worth this much waiting. */
const SHUTDOWN_TIMEOUT_MS = 1000;

export interface Tracing {
  flush: () => Promise<void>;
  /**
   * Sends what is left, for at most a second. Never rejects. Exit the process after it: if the
   * collector is down, the exporter goes on trying for a while.
   */
  shutdown: () => Promise<void>;
}

/** The headers that carry a trace to another process. */
export type TraceCarrier = Record<string, string>;

/**
 * Starts recording for the whole process. Without an endpoint, spans cost next to nothing and
 * go nowhere. A collector that is down loses spans, and nothing else.
 */
export function startTracing(
  service: string,
  {
    endpoint = "",
    sampleRatio = 1,
    exporter,
  }: { endpoint?: string; sampleRatio?: number; exporter?: SpanExporter },
): Tracing {
  if (endpoint === "" && !exporter) {
    return { flush: () => Promise.resolve(), shutdown: () => Promise.resolve() };
  }
  const to = exporter ?? new OTLPTraceExporter({ url: `${endpoint.replace(/\/$/, "")}/v1/traces` });
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": service }),
    sampler: new ParentBasedSampler({
      root: sampleRatio >= 1 ? new AlwaysOnSampler() : new TraceIdRatioBasedSampler(sampleRatio),
    }),
    spanProcessors: [new BatchSpanProcessor({ exporter: to })],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(provider);

  return {
    flush: () => provider.forceFlush(),
    async shutdown() {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS);
      });
      await Promise.race([provider.shutdown().catch(() => undefined), timeout]);
      clearTimeout(timer);
      trace.disable();
      context.disable();
      propagation.disable();
    },
  };
}

const tracer = () => trace.getTracer("forge");

/** Headers, or the fields of a job, that let another process continue the current trace. */
export function carrierOf(): TraceCarrier | undefined {
  const carrier: TraceCarrier = {};
  propagation.inject(context.active(), carrier);
  return Object.keys(carrier).length > 0 ? carrier : undefined;
}

export interface SpanSettings {
  kind?: SpanKind;
  /** No contents, credentials or addresses of users: whoever sees traces may not see those. */
  attributes?: Attributes;
  /** Continues this trace, instead of the current one. */
  parent?: Readonly<Record<string, unknown>> | undefined;
}

/** A span that the caller ends. `run` makes it the current one. */
export function openSpan(name: string, { parent, ...options }: SpanSettings) {
  const from = parent ? propagation.extract(ROOT_CONTEXT, parent) : context.active();
  const span = tracer().startSpan(name, options, from);
  const current = trace.setSpan(from, span);
  return { span, run: <T>(fn: () => T): T => context.with(current, fn) };
}

/** Only the type, because messages can quote what a user wrote. The logs have the rest. */
export function markFailed(span: Span, error: unknown): void {
  span.setAttribute("error.type", error instanceof Error ? error.name : typeof error);
  span.setStatus({ code: SpanStatusCode.ERROR });
}

/** Runs `fn` in a span of its own, which ends with it. */
export async function inSpan<T>(
  name: string,
  settings: SpanSettings,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  const { span, run } = openSpan(name, settings);
  try {
    return await run(() => fn(span));
  } catch (error) {
    markFailed(span, error);
    throw error;
  } finally {
    span.end();
  }
}
