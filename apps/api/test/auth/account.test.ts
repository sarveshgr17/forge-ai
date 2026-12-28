import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { buildApp } from "../../src/app.ts";
import type { Mail } from "../../src/lib/mailer.ts";
import { reply, scriptedModel } from "../ai/model.ts";
import { createSession } from "../deploy/helpers.ts";
import {
  type Actor, authBody, createActor, createProject, errorCode, PASSWORD, post, REFRESH_COOKIE,
  refreshTokenOf, setRole, signup, startApp, testConfig, uniqueEmail,
} from "../helpers.ts";

const NEW_PASSWORD = "another good password";

/** The API with an inbox instead of an email service. */
async function start() {
  const inbox: Mail[] = [];
  const failure: { error?: Error } = {};
  const app = await buildApp(testConfig, {
    model: scriptedModel(reply()),
    mailer: {
      send(mail) {
        if (failure.error) return Promise.reject(failure.error);
        inbox.push(mail);
        return Promise.resolve();
      },
      close: () => undefined,
    },
  });
  onTestFinished(() => app.close());
  await app.ready();
  const mailTo = (email: string, subject: RegExp) =>
    vi.waitFor(() => {
      const mail = inbox.findLast(({ to, subject: line }) => to === email && subject.test(line));
      if (!mail) throw new Error("No such email");
      return mail;
    });
  const tokenIn = ({ text }: Mail) => /#(\S+)/.exec(text)?.[1] ?? "";
  const confirm = (token: string) => post(app, "/api/auth/verify-email", { body: { token } });
  return { app, inbox, failure, mailTo, tokenIn, confirm };
}

const login = (app: FastifyInstance, email: string, password: string) =>
  post(app, "/api/auth/login", { body: { email, password } });
const chat = async (actor: Actor) => {
  const { id } = await createProject(actor);
  return actor.send("POST", `/api/projects/${id}/chat/stream`, { message: "Hi" });
};

describe("confirming an address", () => {
  it("is needed for the AI and nothing else, and works once", async () => {
    const { app, mailTo, tokenIn, confirm } = await start();
    const ada = await createActor(app);
    const refused = await chat(ada);
    expect([refused.statusCode, errorCode(refused)]).toEqual([403, "EMAIL_NOT_VERIFIED"]);
    const { id } = await createProject(ada);
    expect(errorCode(await ada.send("POST", `/api/projects/${id}/publish`))).toBe("EMAIL_NOT_VERIFIED");

    const mail = await mailTo(ada.email, /Confirm/);
    expect(mail.text).toContain("https://forge.test/verify-email#");
    const token = tokenIn(mail);
    expect((await confirm(token)).statusCode).toBe(204);
    expect((await confirm(token)).statusCode).toBe(404);
    expect((await chat(ada)).statusCode).toBe(200);
    expect(authBody(await login(app, ada.email, PASSWORD)).user.isEmailVerified).toBe(true);
  });

  it("refuses a link that has expired, or that a newer one replaced", async () => {
    const { app, inbox, mailTo, tokenIn, confirm } = await start();
    const ada = await createActor(app);
    const first = tokenIn(await mailTo(ada.email, /Confirm/));
    expect((await ada.send("POST", "/api/auth/verify-email/resend")).statusCode).toBe(204);
    expect((await ada.send("POST", "/api/auth/verify-email/resend")).statusCode).toBe(429);
    const second = tokenIn(inbox.at(-1) ?? { to: "", subject: "", text: "", html: "" });
    expect((await confirm(first)).statusCode).toBe(404);
    await app.prisma.emailToken.updateMany({ where: { userId: ada.userId }, data: { expiresAt: new Date(0) } });
    expect((await confirm(second)).statusCode).toBe(404);
  });

  it("signing up works while email does not, and the token is never stored", async () => {
    const { app, failure, mailTo, tokenIn } = await start();
    failure.error = new Error("SMTP is down");
    const ada = await createActor(app);
    expect((await ada.send("POST", "/api/auth/verify-email/resend")).statusCode).toBe(503);
    delete failure.error;
    expect((await ada.send("POST", "/api/auth/verify-email/resend")).statusCode).toBe(204);
    const token = tokenIn(await mailTo(ada.email, /Confirm/));
    const [row] = await app.prisma.emailToken.findMany({ where: { userId: ada.userId } });
    expect(row?.tokenHash).not.toContain(token);
  });

  it("nobody has to, on a server without email", async () => {
    const app = await startApp();
    const { user } = await signup(app);
    expect(user.isEmailVerified).toBe(true);
    const response = await post(app, "/api/auth/forgot-password", { body: { email: user.email } });
    expect(response.statusCode).toBe(503);
  });
});

describe("a forgotten password", () => {
  it("is replaced once, signs out every device, and confirms the address", async () => {
    const { app, mailTo, tokenIn } = await start();
    const { email, refreshToken } = await signup(app);
    expect((await post(app, "/api/auth/forgot-password", { body: { email: email.toUpperCase() } })).statusCode).toBe(202);
    const token = tokenIn(await mailTo(email, /Reset/));
    const reset = () => post(app, "/api/auth/reset-password", { body: { token, password: NEW_PASSWORD } });
    expect((await reset()).statusCode).toBe(204);
    expect((await reset()).statusCode).toBe(404);
    expect((await post(app, "/api/auth/refresh", { refreshToken })).statusCode).toBe(401);
    expect((await login(app, email, PASSWORD)).statusCode).toBe(401);
    expect(authBody(await login(app, email, NEW_PASSWORD)).user.isEmailVerified).toBe(true);
    await mailTo(email, /password was changed/);
  });

  it("does not say whether there is such an account, and sends one email a minute", async () => {
    const { app, inbox, mailTo } = await start();
    const { email } = await signup(app);
    const ask = (address: string) => post(app, "/api/auth/forgot-password", { body: { email: address } });
    const [known, unknown] = await Promise.all([ask(email), ask(uniqueEmail())]);
    expect([known.statusCode, known.body]).toEqual([unknown.statusCode, unknown.body]);
    await mailTo(email, /Reset/);
    await ask(email);
    await app.accounts.close();
    expect(inbox.filter(({ subject }) => subject.startsWith("Reset"))).toHaveLength(1);
  });

  it("a link for one thing does not work for another", async () => {
    const { app, mailTo, tokenIn, confirm } = await start();
    const { email } = await signup(app);
    const verify = tokenIn(await mailTo(email, /Confirm/));
    const body = { token: verify, password: NEW_PASSWORD };
    expect((await post(app, "/api/auth/reset-password", { body })).statusCode).toBe(404);
    await post(app, "/api/auth/forgot-password", { body: { email } });
    expect((await confirm(tokenIn(await mailTo(email, /Reset/)))).statusCode).toBe(404);
  });
});

describe("account settings", () => {
  it("changes the name", async () => {
    const app = await startApp();
    const ada = await createActor(app);
    const response = await ada.send("PATCH", "/api/auth/account", { name: " Ada L. " });
    expect(response.json()).toMatchObject({ name: "Ada L.", email: ada.email });
    expect((await ada.send("PATCH", "/api/auth/account", { name: " " })).statusCode).toBe(400);
  });

  it("changes the address once the new one is confirmed, and tells the old one", async () => {
    const { app, mailTo, tokenIn, confirm } = await start();
    const ada = await createActor(app);
    const bob = await createActor(app);
    const change = (email: string, password = PASSWORD) =>
      ada.send("POST", "/api/auth/account/email", { email, password });
    const email = uniqueEmail();
    expect((await change(email, "wrong password")).statusCode).toBe(403);
    expect(errorCode(await change(bob.email))).toBe("EMAIL_TAKEN");
    expect((await change(email)).statusCode).toBe(202);
    expect((await login(app, ada.email, PASSWORD)).statusCode).toBe(200);
    expect((await confirm(tokenIn(await mailTo(email, /new email/)))).statusCode).toBe(204);
    expect((await login(app, ada.email, PASSWORD)).statusCode).toBe(401);
    expect(authBody(await login(app, email, PASSWORD)).user.isEmailVerified).toBe(true);
    expect((await mailTo(ada.email, /was changed/)).text).toContain(email);
  });

  it("does not change to an address that somebody took in the meantime", async () => {
    const { app, mailTo, tokenIn, confirm } = await start();
    const ada = await createActor(app);
    const email = uniqueEmail();
    await ada.send("POST", "/api/auth/account/email", { email, password: PASSWORD });
    await signup(app, email);
    expect(errorCode(await confirm(tokenIn(await mailTo(email, /new email/))))).toBe("EMAIL_TAKEN");
  });

  it("changes the password, and signs out only the other devices", async () => {
    const app = await startApp();
    const { email, accessToken, refreshToken } = await signup(app);
    const other = refreshTokenOf(await login(app, email, PASSWORD));
    const change = (currentPassword: string) =>
      app.inject({
        method: "POST",
        url: "/api/auth/account/password",
        headers: { authorization: `Bearer ${accessToken}` },
        cookies: { [REFRESH_COOKIE]: refreshToken },
        payload: { currentPassword, newPassword: NEW_PASSWORD },
      });
    expect((await change("wrong password")).statusCode).toBe(403);
    expect((await change(PASSWORD)).statusCode).toBe(204);
    expect((await post(app, "/api/auth/refresh", { refreshToken: other })).statusCode).toBe(401);
    expect((await post(app, "/api/auth/refresh", { refreshToken })).statusCode).toBe(200);
    expect((await login(app, email, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it("signs out other devices", async () => {
    const app = await startApp();
    const { email, accessToken, refreshToken } = await signup(app);
    const other = refreshTokenOf(await login(app, email, PASSWORD));
    const headers = { authorization: `Bearer ${accessToken}` };
    const url = "/api/auth/account/sign-out-others";
    expect((await post(app, url, { headers, refreshToken })).statusCode).toBe(204);
    expect((await post(app, "/api/auth/refresh", { refreshToken: other })).statusCode).toBe(401);
    expect((await post(app, "/api/auth/refresh", { refreshToken })).statusCode).toBe(200);
  });

  it("keeps what each user arranged, one setting at a time", async () => {
    const app = await startApp();
    const [ada, bob] = await Promise.all([createActor(app), createActor(app)]);
    const url = "/api/auth/account/preferences";
    const pinned = [randomUUID()];
    expect((await ada.send("GET", url)).json()).toEqual({});
    await Promise.all([ada.send("PATCH", url, { theme: "dark" }), ada.send("PATCH", url, { pinned })]);
    expect((await ada.send("GET", url)).json()).toEqual({ theme: "dark", pinned });
    expect((await bob.send("GET", url)).json()).toEqual({});
    expect((await ada.send("PATCH", url, { theme: "pink" })).statusCode).toBe(400);
  });

  it("needs a signed-in user for all of it", async () => {
    const app = await startApp();
    for (const [method, url] of [
      ["PATCH", ""], ["DELETE", ""], ["POST", "/email"], ["POST", "/password"],
      ["POST", "/sign-out-others"], ["GET", "/preferences"], ["PATCH", "/preferences"],
    ] as const) {
      const response = await app.inject({ method, url: `/api/auth/account${url}` });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
  });
});

describe("deleting an account", () => {
  const remove = (actor: Actor, password = PASSWORD) => actor.send("DELETE", "/api/auth/account", { password });

  it("deletes the user and the projects that only they own, and leaves the others", async () => {
    const app = await startApp();
    const [ada, bob] = await Promise.all([createActor(app), createActor(app)]);
    const [mine, shared, his] = await Promise.all([createProject(ada), createProject(ada), createProject(bob)]);
    await setRole(app, mine.id, bob, "EDITOR");
    await setRole(app, shared.id, bob, "OWNER");
    await setRole(app, his.id, ada, "EDITOR");
    const session = await createSession(app, { projectId: his.id, userId: ada.userId, status: "READY" });
    const removed = vi.spyOn(app.jobs, "remove");

    expect((await remove(ada, "wrong password")).statusCode).toBe(403);
    expect((await remove(ada)).statusCode).toBe(204);
    expect((await login(app, ada.email, PASSWORD)).statusCode).toBe(401);
    const left = (await bob.send("GET", "/api/projects")).json<{ id: string }[]>().map(({ id }) => id);
    expect(left.sort()).toEqual([shared.id, his.id].sort());
    expect(removed).toHaveBeenCalledWith({ sessionId: session.id, slug: session.slug });
    await signup(app, ada.email); // the address is free again
  });

  it("refuses while there is a plan that goes on", async () => {
    const app = await startApp();
    const ada = await createActor(app);
    const where = { userId: ada.userId };
    await app.prisma.subscription.update({ where, data: { plan: "PRO" } });
    expect((await remove(ada)).statusCode).toBe(409);
    await app.prisma.subscription.update({ where, data: { cancelAtPeriodEnd: true } });
    expect((await remove(ada)).statusCode).toBe(204);
  });
});
