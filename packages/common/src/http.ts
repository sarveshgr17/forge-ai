import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";

declare module "fastify" {
  interface FastifyRequest {
    requestId: string;
  }
}

function requestIdPluginImpl(app: FastifyInstance, _opts: unknown, done: () => void): void {
  app.decorateRequest("requestId", "");

  app.addHook("onRequest", async (request, reply) => {
    const incoming = request.headers["x-request-id"];
    const requestId =
      typeof incoming === "string" && incoming.trim().length > 0 ? incoming.trim() : randomUUID();

    request.requestId = requestId;
    request.log = request.log.child({ requestId });
    reply.header("x-request-id", requestId);
  });

  done();
}

export const requestIdPlugin = Object.assign(requestIdPluginImpl, {
  [Symbol.for("skip-override")]: true,
});

export type HealthCheckFn = () => Promise<boolean>;

export interface HealthResult {
  httpStatus: 200 | 503;
  body: {
    status: "ok" | "fail";
    service: string;
    checks: Record<string, "ok" | "fail">;
  };
}

/**
 * Evaluates dependency health checks in parallel without throwing on failed checks (FND-3).
 */
export async function evaluateHealth(
  service: string,
  checks: Record<string, HealthCheckFn>,
): Promise<HealthResult> {
  const entries = await Promise.all(
    Object.entries(checks).map(async ([name, check]) => {
      try {
        return [name, (await check()) ? "ok" : "fail"] as const;
      } catch {
        return [name, "fail"] as const;
      }
    }),
  );
  const allOk = entries.every(([, status]) => status === "ok");
  return {
    httpStatus: allOk ? 200 : 503,
    body: {
      status: allOk ? "ok" : "fail",
      service,
      checks: Object.fromEntries(entries),
    },
  };
}

/**
 * Registers GET /livez and GET /health on a Fastify instance (FND-3).
 */
export function registerHealthRoutes(
  app: FastifyInstance,
  service: string,
  checks: Record<string, HealthCheckFn>,
): void {
  app.get("/livez", async () => ({ status: "ok", service }));

  app.get("/health", async (_request, reply) => {
    const result = await evaluateHealth(service, checks);
    return reply.status(result.httpStatus).send(result.body);
  });
}
