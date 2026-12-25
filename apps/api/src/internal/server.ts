import { createHash, timingSafeEqual } from "node:crypto";
import { DomainError } from "@forge/shared";
import Fastify, { type FastifyInstance } from "fastify";
import type { Config } from "../config.ts";
import { handleError, registerErrors } from "../plugins/errors.ts";
import { registerPathGuard } from "../plugins/path-guard.ts";
import { registerInternalRoutes } from "./routes.ts";

declare module "fastify" {
  interface FastifyContextConfig {
    /** Who may use an internal route. The runner, unless it says otherwise. */
    caller?: "runner" | "preview-proxy";
  }
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * The API for apps/runner, and one route for apps/preview-proxy, which has a token of its own
 * because it faces the internet. It has its own port, which must never be published, and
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

  const expected = {
    runner: digest(`Bearer ${config.internal.token}`),
    "preview-proxy": digest(`Bearer ${config.internal.previewToken}`),
  };
  internal.addHook("onRequest", (request, _reply, done) => {
    const { caller = "runner" } = request.routeOptions.config;
    if (!timingSafeEqual(digest(request.headers.authorization ?? ""), expected[caller])) {
      throw new DomainError("UNAUTHENTICATED", "Service token required");
    }
    done();
  });
  registerInternalRoutes(internal, app.sandboxes);

  app.addHook("preClose", () => internal.close());
  await internal.ready();
  return internal;
}
