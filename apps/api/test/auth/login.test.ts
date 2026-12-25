import { expect, it } from "vitest";
import { authBody, errorCode, PASSWORD, post, refreshCookie, signup, startApp, uniqueEmail } from "../helpers.ts";

const URL = "/api/auth/login";

it("logs in with the email in any case, in a new token family", async () => {
  const app = await startApp();
  const { email, user } = await signup(app);
  const response = await post(app, URL, { body: { email: email.toUpperCase(), password: PASSWORD } });
  expect(response.statusCode).toBe(200);
  expect(authBody(response).user).toEqual(user);
  expect(refreshCookie(response)).toBeDefined();
  const tokens = await app.prisma.refreshToken.findMany({ where: { userId: user.id } });
  expect(new Set(tokens.map((token) => token.familyId)).size).toBe(2);
});

it("answers a wrong password and an unknown email identically", async () => {
  const app = await startApp();
  const { email } = await signup(app);
  const wrong = await post(app, URL, { body: { email, password: "wrong password" } });
  const unknown = await post(app, URL, { body: { email: uniqueEmail(), password: "wrong password" } });
  expect(wrong.statusCode).toBe(401);
  expect(errorCode(wrong)).toBe("INVALID_CREDENTIALS");
  expect(unknown.statusCode).toBe(wrong.statusCode);
  expect(unknown.body).toBe(wrong.body);
  expect(refreshCookie(wrong)).toBeUndefined();
  expect(refreshCookie(unknown)).toBeUndefined();
});
