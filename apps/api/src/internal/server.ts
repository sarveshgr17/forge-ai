import { createHash, timingSafeEqual } from "node:crypto";
import { DomainError } from "@forge/shared";
import Fastify, { type FastifyInstance } from "fastify";
import type { Config } from "../config.ts";
import { handleError, registerErrors } from "../plugins/errors.ts";
import { registerPathGuard } from "../plugins/path-guard.ts";
import { registerInternalRoutes } from "./routes.ts";

const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * The API that only apps/runner uses. It has its own port, which must never be published, and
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
  registerErrors(internal);
  registerPathGuard(internal);

  const expected = digest(`Bearer ${config.internal.token}`);
  internal.addHook("onRequest", (request, _reply, done) => {
    if (!timingSafeEqual(digest(request.headers.authorization ?? ""), expected)) {
      throw new DomainError("UNAUTHENTICATED", "Service token required");
    }
    done();
  });
  registerInternalRoutes(internal, app.sandboxes);

  app.addHook("preClose", () => internal.close());
  await internal.ready();
  return internal;
}
