import { DomainError } from "@forge/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { type JwtConfig, verifyAccessToken } from "../modules/auth/tokens.ts";

declare module "fastify" {
  interface FastifyInstance {
    /** Route hook: requires a valid access token and sets `request.userId`. */
    authenticate: (request: FastifyRequest) => Promise<void>;
  }
  interface FastifyRequest {
    /** Empty unless the route uses `authenticate`. */
    userId: string;
  }
}

export function registerAuth(app: FastifyInstance, jwt: JwtConfig): void {
  app.decorateRequest("userId", "");
  app.decorate("authenticate", async (request: FastifyRequest) => {
    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? "")?.[1];
    if (token === undefined) throw new DomainError("UNAUTHENTICATED", "Sign in required");
    request.userId = await verifyAccessToken(token, jwt);
  });
}
