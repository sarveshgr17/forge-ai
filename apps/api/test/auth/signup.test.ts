import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { authBody, errorCode, PASSWORD, post, refreshCookie, startApp, uniqueEmail } from "../helpers.ts";

const URL = "/api/auth/signup";

describe("POST /api/auth/signup", () => {
  it("creates a user with a normalised email, an Argon2id hash and a FREE plan", async () => {
    const app = await startApp();
    const id = randomUUID();
    const response = await post(app, URL, {
      body: { email: `  Ada-${id.toUpperCase()}@Example.COM `, name: " Ada ", password: PASSWORD },
    });
    expect(response.statusCode).toBe(201);
    expect(response.headers["cache-control"]).toBe("no-store");
    const { user } = authBody(response);
    expect(user).toMatchObject({ email: `ada-${id}@example.com`, name: "Ada" });

    const row = await app.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      include: { subscription: true },
    });
    expect(row.email).toBe(`ada-${id}@example.com`);
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);
    expect(row.subscription).toMatchObject({ plan: "FREE", status: "ACTIVE" });
  });

  it("never returns the password, its hash or the refresh token in the body", async () => {
    const app = await startApp();
    const response = await post(app, URL, {
      body: { email: uniqueEmail(), name: "Ada", password: PASSWORD },
    });
    expect(response.body).not.toContain("argon2");
    expect(response.body).not.toContain(PASSWORD);
    const token = refreshCookie(response)?.value;
    expect(token).toBeTruthy();
    expect(response.body).not.toContain(token);
  });

  it("returns 409 for the same email in a different case", async () => {
    const app = await startApp();
    const email = uniqueEmail();
    const body = { email, name: "Ada", password: PASSWORD };
    expect((await post(app, URL, { body })).statusCode).toBe(201);
    const second = await post(app, URL, { body: { ...body, email: email.toUpperCase() } });
    expect(second.statusCode).toBe(409);
    expect(errorCode(second)).toBe("EMAIL_TAKEN");
    expect(refreshCookie(second)).toBeUndefined();
  });

  it("creates one user when the same email signs up twice at once", async () => {
    const app = await startApp();
    const body = { email: uniqueEmail(), name: "Ada", password: PASSWORD };
    const responses = await Promise.all([post(app, URL, { body }), post(app, URL, { body })]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  });

  it.each([
    ["a malformed email", { email: "nope" }],
    ["a missing email", { email: undefined }],
    ["an empty name", { name: "   " }],
    ["a 51-character name", { name: "a".repeat(51) }],
    ["a name with a NUL", { name: "a\u0000b" }],
    ["a 9-character password", { password: "a".repeat(9) }],
    ["a 73-character password", { password: "a".repeat(73) }],
  ])("returns 400 for %s", async (_case, change) => {
    const app = await startApp();
    const response = await post(app, URL, {
      body: { email: uniqueEmail(), name: "Ada", password: PASSWORD, ...change },
    });
    expect(response.statusCode).toBe(400);
    expect(errorCode(response)).toBe("VALIDATION_FAILED");
  });

  it("returns 400 for malformed JSON and for no body", async () => {
    const app = await startApp();
    const malformed = await post(app, URL, {
      body: "{",
      headers: { "content-type": "application/json" },
    });
    expect(malformed.statusCode).toBe(400);
    expect(errorCode(malformed)).toBe("VALIDATION_FAILED");
    expect((await post(app, URL)).statusCode).toBe(400);
  });
});
