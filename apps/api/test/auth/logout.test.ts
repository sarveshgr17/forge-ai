import { expect, it } from "vitest";
import { post, refreshCookie, refreshTokenOf, signup, startApp } from "../helpers.ts";

const URL = "/api/auth/logout";

it("revokes the family and clears the cookie", async () => {
  const app = await startApp();
  const { refreshToken: first } = await signup(app);
  const second = refreshTokenOf(await post(app, "/api/auth/refresh", { refreshToken: first }));
  const response = await post(app, URL, { refreshToken: second });
  expect(response.statusCode).toBe(204);
  const cookie = refreshCookie(response);
  expect(cookie).toMatchObject({ value: "", path: "/api/auth", httpOnly: true, secure: true });
  expect(cookie?.expires?.getTime()).toBeLessThan(Date.now());
  expect((await post(app, "/api/auth/refresh", { refreshToken: second })).statusCode).toBe(401);
});

it("succeeds without a session", async () => {
  const app = await startApp();
  expect((await post(app, URL)).statusCode).toBe(204);
  expect((await post(app, URL, { refreshToken: "unknown" })).statusCode).toBe(204);
});
