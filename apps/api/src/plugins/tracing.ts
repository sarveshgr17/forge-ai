import { openSpan, SpanKind } from "@forge/telemetry";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { measuredRoute } from "./metrics.ts";

/**
 * A span for each request, which is the current one in its handlers. Only the internal API
 * continues the caller's trace: anybody could send us one from outside.
 */
export function registerTracing(app: FastifyInstance, { trustCaller }: { trustCaller: boolean }): void {
  const open = new WeakMap<FastifyRequest, ReturnType<typeof openSpan>>();

  app.addHook("onRequest", (request, _reply, done) => {
    const route = measuredRoute(request);
    if (route === undefined) {
      done();
      return;
    }
    const { method, headers } = request;
    const current = openSpan(`${method} ${route}`, {
      kind: SpanKind.SERVER,
      attributes: { "http.request.method": method, "http.route": route },
      parent: trustCaller ? headers : {},
    });
    open.set(request, current);
    current.run(done);
  });
  // Again, because reading a body goes on in the context of the connection.
  app.addHook("preValidation", (request, _reply, done) => {
    const current = open.get(request);
    if (current) current.run(done);
    else done();
  });
  app.addHook("onResponse", (request, reply, done) => {
    const span = open.get(request)?.span;
    span?.setAttribute("http.response.status_code", reply.statusCode);
    if (reply.statusCode >= 500) span?.setAttribute("error.type", String(reply.statusCode));
    span?.end();
    done();
  });
}
