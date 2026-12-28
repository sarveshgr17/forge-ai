import {
  changeEmailSchema,
  changePasswordSchema,
  deleteAccountSchema,
  emailTokenSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  savedPreferencesSchema,
  updateAccountSchema,
} from "@forge/shared";
import type { FastifyInstance } from "fastify";
import { ACCOUNT_RATE_LIMIT, AUTH_RATE_LIMIT, SAVE_RATE_LIMIT } from "../../plugins/rate-limit.ts";
import { COOKIE_OPTIONS, REFRESH_COOKIE } from "./routes.ts";

/** Under /api/auth, because the refresh cookie, which says which device this is, only goes there. */
export function registerAccountRoutes(app: FastifyInstance): void {
  const { accounts } = app;
  const anybody = { config: { rateLimit: AUTH_RATE_LIMIT } };
  const signedIn = { onRequest: app.authenticate, config: { rateLimit: ACCOUNT_RATE_LIMIT } };
  const often = { onRequest: app.authenticate, config: { rateLimit: SAVE_RATE_LIMIT } };

  app.post("/api/auth/verify-email", anybody, async (request, reply) => {
    await accounts.confirm(emailTokenSchema.parse(request.body).token);
    return reply.code(204).send();
  });
  app.post("/api/auth/verify-email/resend", signedIn, async (request, reply) => {
    await accounts.resend(request.userId);
    return reply.code(204).send();
  });
  app.post("/api/auth/forgot-password", anybody, (request, reply) => {
    accounts.forgot(forgotPasswordSchema.parse(request.body).email);
    return reply.code(202).send();
  });
  app.post("/api/auth/reset-password", anybody, async (request, reply) => {
    await accounts.reset(resetPasswordSchema.parse(request.body));
    return reply.code(204).send();
  });

  app.patch("/api/auth/account", signedIn, (request) =>
    accounts.rename(request.userId, updateAccountSchema.parse(request.body)),
  );
  app.post("/api/auth/account/email", signedIn, async (request, reply) => {
    await accounts.changeEmail(request.userId, changeEmailSchema.parse(request.body));
    return reply.code(202).send();
  });
  app.post("/api/auth/account/password", signedIn, async (request, reply) => {
    const input = changePasswordSchema.parse(request.body);
    await accounts.changePassword(request.userId, input, request.cookies[REFRESH_COOKIE]);
    return reply.code(204).send();
  });
  app.post("/api/auth/account/sign-out-others", signedIn, async (request, reply) => {
    await accounts.signOutOthers(request.userId, request.cookies[REFRESH_COOKIE]);
    return reply.code(204).send();
  });
  app.delete("/api/auth/account", signedIn, async (request, reply) => {
    await accounts.remove(request.userId, deleteAccountSchema.parse(request.body).password);
    return reply.clearCookie(REFRESH_COOKIE, COOKIE_OPTIONS).code(204).send();
  });

  app.get("/api/auth/account/preferences", { onRequest: app.authenticate }, (request) =>
    accounts.preferences(request.userId),
  );
  app.patch("/api/auth/account/preferences", often, (request) =>
    accounts.savePreferences(request.userId, savedPreferencesSchema.parse(request.body)),
  );
}
