import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Metrics } from "../telemetry.ts";

declare module "fastify" {
  interface FastifyContextConfig {
    /** The answer is an event stream, which stays open for as long as it likes. */
    isStream?: boolean;
  }
}

/** Asked for by machines, all the time. */
const NOT_MEASURED = new Set(["/health", "/ready", "/metrics"]);

/** The pattern of the route, because URLs hold IDs. Undefined if nobody wants to know. */
export function measuredRoute({ routeOptions: { url } }: FastifyRequest): string | undefined {
  if (url === undefined) return "unmatched";
  return NOT_MEASURED.has(url) ? undefined : url;
}

export function registerRequestMetrics(app: FastifyInstance, metrics: Metrics): void {
  const observe = (request: FastifyRequest, reply: FastifyReply) => {
    const route = measuredRoute(request);
    if (route === undefined) return;
    const labels = { method: request.method, route, status: String(reply.statusCode) };
    metrics.request(labels, reply.elapsedTime / 1000);
  };
  app.addHook("onSend", (request, reply, _payload, done) => {
    if (request.routeOptions.config.isStream) observe(request, reply);
    done();
  });
  app.addHook("onResponse", (request, reply, done) => {
    if (!request.routeOptions.config.isStream) observe(request, reply);
    done();
  });
}
