import type { CookieSerializeOptions } from "@fastify/cookie";
import { type AuthResponse, DomainError, loginSchema, signupSchema } from "@forge/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { AUTH_RATE_LIMIT, REFRESH_RATE_LIMIT } from "../../plugins/rate-limit.ts";
import * as service from "./service.ts";
import { type JwtConfig, signAccessToken } from "./tokens.ts";

const PREFIX = "/api/auth";
export const REFRESH_COOKIE = "forge_refresh";
// Browsers accept Secure cookies from localhost, so this needs no development exception.
export const COOKIE_OPTIONS: CookieSerializeOptions = {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: PREFIX,
};

export async function registerAuthRoutes(app: FastifyInstance, jwt: JwtConfig): Promise<void> {
  async function startSession(
    reply: FastifyReply,
    { user, refreshToken }: service.Session,
  ): Promise<AuthResponse> {
    const accessToken = await signAccessToken(user.id, jwt);
    reply.setCookie(REFRESH_COOKIE, refreshToken, {
      ...COOKIE_OPTIONS,
      maxAge: service.REFRESH_TTL_SECONDS,
    });
    return { user, accessToken };
  }

  await app.register(
    (routes, _options, done) => {
      const { prisma, accounts } = routes;
      const limited = { config: { rateLimit: AUTH_RATE_LIMIT } };

      routes.addHook("onRequest", (_request, reply, next) => {
        reply.header("cache-control", "no-store");
        next();
      });

      routes.post("/signup", limited, async (request, reply) => {
        const input = signupSchema.parse(request.body);
        const session = await service.signup(prisma, input, { isVerified: !accounts.hasEmail });
        accounts.welcome(session.user);
        reply.code(201);
        return startSession(reply, session);
      });

      routes.post("/login", limited, async (request, reply) => {
        const session = await service.login(prisma, loginSchema.parse(request.body));
        return startSession(reply, session);
      });

      routes.post("/refresh", { config: { rateLimit: REFRESH_RATE_LIMIT } }, async (request, reply) => {
        const token = request.cookies[REFRESH_COOKIE];
        const result = token
          ? await service.refresh(prisma, token)
          : ({ status: "invalid" } as const);
        if (result.status === "rotated") return startSession(reply, result.session);

        if (result.status === "reused") {
          const { userId, familyId } = result;
          request.log.warn({ userId, familyId }, "Refresh token reused; family revoked");
        }
        reply.clearCookie(REFRESH_COOKIE, COOKIE_OPTIONS);
        throw new DomainError("UNAUTHENTICATED", "Sign in again");
      });

      routes.post("/logout", limited, async (request, reply) => {
        const token = request.cookies[REFRESH_COOKIE];
        if (token) await service.logout(prisma, token);
        reply.clearCookie(REFRESH_COOKIE, COOKIE_OPTIONS);
        return reply.code(204).send();
      });

      done();
    },
    { prefix: PREFIX },
  );
}
