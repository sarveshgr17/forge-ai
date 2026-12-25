import { DomainError } from "@forge/shared";
import type { FastifyInstance } from "fastify";

/**
 * Encoded `.`, `/`, `\`, `%` and control characters. No route needs them, and each could
 * mean something different to a proxy, the router and a handler.
 */
const UNSAFE_ESCAPE = /%(?:2e|2f|5c|25|[01][0-9a-f]|7f)/i;
const DOT_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/;

export function isUnsafePath(url: string): boolean {
  const path = url.split("?", 1)[0] ?? "";
  return path.includes("\\") || UNSAFE_ESCAPE.test(path) || DOT_SEGMENT.test(path);
}

/** Must be registered before any other hook, so that it runs before auth and rate limits. */
export function registerPathGuard(app: FastifyInstance): void {
  app.addHook("onRequest", (request, _reply, done) => {
    if (isUnsafePath(request.raw.url ?? "")) {
      throw new DomainError("INVALID_PATH", "Invalid path");
    }
    done();
  });
}
