import { DomainError } from "@forge/shared";
import { hasToken } from "@forge/telemetry";
import Fastify, { type FastifyInstance } from "fastify";
import type { Config } from "../config.ts";
import { registerDrain } from "../lib/drain.ts";
import { handleError, registerErrors } from "../plugins/errors.ts";
import { registerRequestMetrics } from "../plugins/metrics.ts";
import { registerPathGuard } from "../plugins/path-guard.ts";
import { registerTracing } from "../plugins/tracing.ts";
import { registerAppRoutes } from "./app-routes.ts";
import { registerInternalRoutes } from "./routes.ts";

declare module "fastify" {
  interface FastifyContextConfig {
    /** Who may use an internal route. The runner, unless it says otherwise. */
    caller?: "runner" | "preview-proxy" | "prometheus";
  }
}

/**
 * The API for apps/runner, some routes for apps/preview-proxy, which has a token of its own
 * because it faces the internet, and the metrics, which have another. It has its own port, which must never be published, and
 * it closes together with the public app, whose connections it shares.
 */
export async function buildInternalServer(
  app: FastifyInstance,
  config: Config,
): Promise<FastifyInstance> {
  const internal = Fastify({
    logger: { level: config.logLevel },
    frameworkErrors: (error, request, reply) => {
      handleError(new DomainError("INVALID_PATH", "Invalid path", { cause: error }), request, reply);
    },
  });
  registerDrain(internal, config.drainTimeoutMs);
  registerErrors(internal);
  registerPathGuard(internal);
  registerTracing(internal, { trustCaller: true });
  registerRequestMetrics(internal, app.metrics);

  const tokens = {
    runner: config.internal.token,
    "preview-proxy": config.internal.previewToken,
    prometheus: config.telemetry.metricsToken,
  };
  internal.addHook("onRequest", (request, _reply, done) => {
    const { caller = "runner" } = request.routeOptions.config;
    if (!hasToken(request.headers.authorization, tokens[caller])) {
      throw new DomainError("UNAUTHENTICATED", "Service token required");
    }
    done();
  });
  registerInternalRoutes(internal, app);
  registerAppRoutes(internal, app);
  if (config.telemetry.metricsToken !== "") {
    const { registry } = app.metrics;
    internal.get("/metrics", { config: { caller: "prometheus" } }, async (_request, reply) =>
      reply.type(registry.contentType).send(await registry.metrics()),
    );
  }

  app.addHook("preClose", () => internal.close());
  await internal.ready();
  return internal;
}
