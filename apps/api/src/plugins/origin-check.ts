import { DomainError } from "@forge/shared";
import type { FastifyInstance } from "fastify";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Stops other sites from using the refresh cookie. Browsers always send `Origin` on
 * cross-origin writes, so a request without one is not from another site's page.
 */
export function registerOriginCheck(app: FastifyInstance, webOrigin: string): void {
  app.addHook("onRequest", (request, _reply, done) => {
    const { origin } = request.headers;
    if (!SAFE_METHODS.has(request.method) && origin !== undefined && origin !== webOrigin) {
      throw new DomainError("FORBIDDEN", "Origin not allowed");
    }
    done();
  });
}
