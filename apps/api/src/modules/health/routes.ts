import type { FastifyInstance } from "fastify";

const CHECK_TIMEOUT_MS = 2000;

function withTimeout(check: Promise<unknown>): Promise<unknown> {
  const { promise, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => { reject(new Error("Timed out")); }, CHECK_TIMEOUT_MS);
  return Promise.race([check, promise]).finally(() => { clearTimeout(timer); });
}

export function registerHealthRoutes(app: FastifyInstance): void {
  /** Liveness: the process answers. It must not depend on other services. */
  app.get("/health", () => ({ status: "ok" }));

  /** Readiness: this instance can serve traffic. */
  app.get("/ready", async (request, reply) => {
    const run = async (name: string, check: Promise<unknown>) => {
      try {
        await withTimeout(check);
        return "ok";
      } catch (error) {
        request.log.warn({ err: error, check: name }, "Readiness check failed");
        return "failed";
      }
    };
    const [postgres, redis, s3] = await Promise.all([
      run("postgres", app.prisma.$queryRaw`SELECT 1`),
      run("redis", app.redis.ping()),
      run("s3", app.blobs.check()),
    ]);
    const ready = postgres === "ok" && redis === "ok" && s3 === "ok";
    reply.code(ready ? 200 : 503);
    return { status: ready ? "ok" : "unavailable", checks: { postgres, redis, s3 } };
  });
}
