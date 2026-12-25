import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  authBody, errorCode, PASSWORD, post, refreshCookie, refreshTokenOf, signup, startApp, WEB_ORIGIN,
} from "../helpers.ts";

const URL = "/api/auth/refresh";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe("POST /api/auth/refresh", () => {
  it("rotates the token, and stores only its hash", async () => {
    const app = await startApp();
    const { refreshToken, user } = await signup(app);
    const response = await post(app, URL, { refreshToken });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(authBody(response).user).toEqual(user);

    const next = refreshTokenOf(response);
    expect(next).not.toBe(refreshToken);
    const rows = await app.prisma.refreshToken.findMany({ where: { userId: user.id } });
    const oldRow = rows.find((row) => row.tokenHash === sha256(refreshToken));
    const newRow = rows.find((row) => row.tokenHash === sha256(next));
    expect(rows).toHaveLength(2);
    expect(oldRow?.replacedById).toBe(newRow?.id);
    expect(oldRow?.revokedAt).not.toBeNull();
    expect(newRow).toMatchObject({ revokedAt: null, familyId: oldRow?.familyId });
  });

  it("sends the cookie as HttpOnly, Secure and SameSite=Lax, for the auth routes only", async () => {
    const app = await startApp();
    const { refreshToken } = await signup(app);
    const cookie = refreshCookie(await post(app, URL, { refreshToken }));
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/api/auth" });
    expect(cookie?.maxAge).toBeGreaterThan(0);
    expect(cookie).not.toHaveProperty("domain");
  });

  it("revokes the whole family when an old token is reused, but not other logins", async () => {
    const app = await startApp();
    const { refreshToken: first, email } = await signup(app);
    const otherLogin = refreshTokenOf(
      await post(app, "/api/auth/login", { body: { email, password: PASSWORD } }),
    );
    const second = refreshTokenOf(await post(app, URL, { refreshToken: first }));
    const third = refreshTokenOf(await post(app, URL, { refreshToken: second }));

    const reuse = await post(app, URL, { refreshToken: first });
    expect(reuse.statusCode).toBe(401);
    expect(errorCode(reuse)).toBe("UNAUTHENTICATED");
    expect(refreshCookie(reuse)?.value).toBe("");

    expect((await post(app, URL, { refreshToken: third })).statusCode).toBe(401);
    expect((await post(app, URL, { refreshToken: otherLogin })).statusCode).toBe(200);
  });

  it("lets exactly one of two concurrent refreshes win", async () => {
    const app = await startApp();
    const { refreshToken, user } = await signup(app);
    const responses = await Promise.all([
      post(app, URL, { refreshToken }),
      post(app, URL, { refreshToken }),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 401]);
    // The loser presented a used token, which is reuse. See DECISIONS.md.
    expect(await app.prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
  });

  it("leaves no live token when reuse races a rotation", async () => {
    const app = await startApp();
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        const { refreshToken: first, user } = await signup(app);
        const second = refreshTokenOf(await post(app, URL, { refreshToken: first }));
        await Promise.all([
          post(app, URL, { refreshToken: second }),
          post(app, URL, { refreshToken: first }),
        ]);
        const live = await app.prisma.refreshToken.count({
          where: { userId: user.id, revokedAt: null },
        });
        expect(live).toBe(0);
      }),
    );
  });

  it("rejects missing, unknown and expired tokens", async () => {
    const app = await startApp();
    const { refreshToken } = await signup(app);
    await app.prisma.refreshToken.update({
      where: { tokenHash: sha256(refreshToken) },
      data: { createdAt: new Date(Date.now() - 2000), expiresAt: new Date(Date.now() - 1000) },
    });
    const responses = await Promise.all([
      post(app, URL),
      post(app, URL, { refreshToken: "unknown" }),
      post(app, URL, { refreshToken }),
    ]);
    expect(responses.map((r) => r.statusCode)).toEqual([401, 401, 401]);
  });

  it.each(["https://evil.test", "null"])("rejects Origin %s without using the token", async (origin) => {
    const app = await startApp();
    const { refreshToken } = await signup(app);
    const foreign = await post(app, URL, { refreshToken, headers: { origin } });
    expect(foreign.statusCode).toBe(403);
    expect(errorCode(foreign)).toBe("FORBIDDEN");
    const own = await post(app, URL, { refreshToken, headers: { origin: WEB_ORIGIN } });
    expect(own.statusCode).toBe(200);
  });
});
