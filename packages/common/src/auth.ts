import type { FastifyInstance } from "fastify";
import { AppError } from "./errors.js";

export interface PublicRouteRule {
  method?: string;
  path: string;
}

export interface AuthPluginOptions {
  publicRoutes?: PublicRouteRule[];
}

declare module "fastify" {
  interface FastifyRequest {
    userId: number;
  }
}

const DEFAULT_PUBLIC_PATHS = new Set(["/health", "/livez"]);

function isSkippedRoute(method: string, url: string, publicRoutes: PublicRouteRule[]): boolean {
  const path = url.split("?")[0] ?? url;
  if (DEFAULT_PUBLIC_PATHS.has(path) || path.startsWith("/internal/")) {
    return true;
  }
  return publicRoutes.some(
    (rule) =>
      rule.path === path && (!rule.method || rule.method.toUpperCase() === method.toUpperCase()),
  );
}

function authPluginImpl(
  app: FastifyInstance,
  opts: AuthPluginOptions,
  done: () => void,
): void {
  const publicRoutes = opts.publicRoutes ?? [];
  app.decorateRequest("userId", 0);

  app.addHook("onRequest", async (request) => {
    if (!request.routeOptions?.url || isSkippedRoute(request.method, request.url, publicRoutes)) {
      return;
    }

    const raw = request.headers["x-user-id"];
    if (typeof raw !== "string" || !/^[1-9]\d*$/.test(raw)) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    }

    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    }

    request.userId = parsed;
  });

  done();
}

export const authPlugin = Object.assign(authPluginImpl, {
  [Symbol.for("skip-override")]: true,
});
