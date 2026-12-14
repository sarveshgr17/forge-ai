import { Writable } from "node:stream";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import bcrypt from "bcryptjs";
import { jwtVerify } from "jose";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../src/app.js";
import { createDb, runMigrations } from "../src/db/index.js";
import { plans, subscriptions, users } from "../src/db/schema.js";

const JWT_SECRET = "test-jwt-secret-must-be-at-least-32-bytes";

describe("account Phase 1 (AUTH-1..AUTH-7)", () => {
  let container: StartedPostgreSqlContainer;
  let pool: Pool;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    pool = new Pool({ connectionString: container.getConnectionUri() });
    await runMigrations(pool);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  }, 30_000);

  beforeEach(async () => {
    await pool.query("TRUNCATE TABLE subscriptions, users RESTART IDENTITY CASCADE");
  });

  function makeApp(stream?: Writable) {
    const db = createDb(pool);
    return buildApp({
      db,
      jwtSecret: JWT_SECRET,
      logLevel: "info",
      logDestination: stream,
      checkPostgres: async () => {
        await pool.query("SELECT 1");
        return true;
      },
    });
  }

  test("AUTH-5 migration seeds FREE and PRO plans with §7.1 values", async () => {
    const db = createDb(pool);
    const allPlans = await db.select().from(plans);
    const byCode = Object.fromEntries(allPlans.map((p) => [p.code, p]));

    expect(byCode.FREE).toMatchObject({
      code: "FREE",
      dailyTokenLimit: 50_000,
      maxProjects: 3,
      priceInr: 0,
    });
    expect(byCode.PRO).toMatchObject({
      code: "PRO",
      dailyTokenLimit: 500_000,
      maxProjects: 25,
      priceInr: 499,
    });
  });

  test("AUTH-1 signup creates user and ACTIVE FREE subscription, returns 201 with token; duplicate email (any case) returns 409 EMAIL_TAKEN; password under 8 chars returns 400", async () => {
    const app = makeApp();

    const shortPw = await app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: { email: "short@example.com", name: "Short", password: "1234567" },
    });
    expect(shortPw.statusCode).toBe(400);
    expect(shortPw.json().error).toBe("VALIDATION_FAILED");

    const res = await app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: { email: "Alice@Example.COM", name: "Alice", password: "password123" },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(typeof body.token).toBe("string");
    expect(body.user).toEqual({ id: 1, email: "alice@example.com", name: "Alice" });

    const db = createDb(pool);
    const subRows = await db.select().from(subscriptions);
    expect(subRows).toHaveLength(1);
    expect(subRows[0]).toMatchObject({
      userId: 1,
      status: "ACTIVE",
      currentPeriodEnd: null,
      providerSubscriptionId: null,
    });

    const dup = await app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: { email: "ALICE@example.com", name: "Alice 2", password: "password123" },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe("EMAIL_TAKEN");
  });

  test("AUTH-2 login returns 200 with token for valid credentials and identical 401 INVALID_CREDENTIALS for wrong password or unknown email", async () => {
    const app = makeApp();
    await app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: { email: "bob@example.com", name: "Bob", password: "password123" },
    });

    const ok = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "BOB@example.com", password: "password123" },
    });
    expect(ok.statusCode).toBe(200);
    expect(typeof ok.json().token).toBe("string");
    expect(ok.json().user).toEqual({ id: 1, email: "bob@example.com", name: "Bob" });

    const wrongPw = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "bob@example.com", password: "wrong-password" },
    });
    const unknownEmail = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "nobody@example.com", password: "password123" },
    });

    expect(wrongPw.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    expect(wrongPw.json().error).toBe("INVALID_CREDENTIALS");
    expect(unknownEmail.json()).toEqual(wrongPw.json());
  });

  test("AUTH-3 tokens are HS256 with { sub, email } claims and 7-day expiry", async () => {
    const app = makeApp();
    const signup = await app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: { email: "carol@example.com", name: "Carol", password: "password123" },
    });
    const token = signup.json().token as string;
    const { payload, protectedHeader } = await jwtVerify(
      token,
      new TextEncoder().encode(JWT_SECRET),
    );

    expect(protectedHeader.alg).toBe("HS256");
    expect(payload.sub).toBe("1");
    expect(payload.email).toBe("carol@example.com");
    expect(typeof payload.iat).toBe("number");
    expect(typeof payload.exp).toBe("number");
    expect(payload.exp! - payload.iat!).toBe(7 * 24 * 60 * 60);
  });

  test("AUTH-4 GET /auth/me returns user, plan, and subscription matching §8.1", async () => {
    const app = makeApp();
    const signup = await app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: { email: "dave@example.com", name: "Dave", password: "password123" },
    });
    const userId = signup.json().user.id as number;

    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { "x-user-id": String(userId) },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({
      user: { id: userId, email: "dave@example.com", name: "Dave" },
      plan: { code: "FREE", name: "Free", dailyTokenLimit: 50_000, maxProjects: 3 },
      subscription: { status: "ACTIVE", currentPeriodEnd: null },
    });
  });

  test("AUTH-6 password uses bcryptjs cost 10, hash never leaves service, and logs contain no password", async () => {
    const chunks: string[] = [];
    const logStream = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(chunk.toString());
        cb();
      },
    });
    const app = makeApp(logStream);
    const rawPassword = "super-secret-password-987";

    const signup = await app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: { email: "eve@example.com", name: "Eve", password: rawPassword },
    });
    expect(signup.statusCode).toBe(201);
    expect(JSON.stringify(signup.json())).not.toContain("passwordHash");
    expect(JSON.stringify(signup.json())).not.toContain("password_hash");

    const db = createDb(pool);
    const [row] = await db.select().from(users);
    expect(row).toBeDefined();
    expect(row!.passwordHash).toMatch(/^\$2[aby]\$10\$/);
    expect(await bcrypt.compare(rawPassword, row!.passwordHash)).toBe(true);

    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { "x-user-id": String(row!.id) },
    });
    expect(JSON.stringify(me.json())).not.toContain("passwordHash");
    expect(JSON.stringify(me.json())).not.toContain(row!.passwordHash);

    expect(chunks.join("")).not.toContain(rawPassword);
  });

  test("AUTH-7 internal routes return plan, email lookup (404 USER_NOT_FOUND for unknown), and batch users by ids", async () => {
    const app = makeApp();
    const u1 = (
      await app.inject({
        method: "POST",
        url: "/auth/signup",
        payload: { email: "u1@example.com", name: "User One", password: "password123" },
      })
    ).json().user;
    const u2 = (
      await app.inject({
        method: "POST",
        url: "/auth/signup",
        payload: { email: "u2@example.com", name: "User Two", password: "password123" },
      })
    ).json().user;

    const planRes = await app.inject({
      method: "GET",
      url: `/internal/users/${u1.id}/plan`,
    });
    expect(planRes.statusCode).toBe(200);
    expect(planRes.json()).toEqual({
      planCode: "FREE",
      dailyTokenLimit: 50_000,
      maxProjects: 3,
    });

    const missingPlan = await app.inject({
      method: "GET",
      url: "/internal/users/999999/plan",
    });
    expect(missingPlan.statusCode).toBe(404);
    expect(missingPlan.json().error).toBe("USER_NOT_FOUND");

    const lookupOk = await app.inject({
      method: "GET",
      url: "/internal/users/lookup?email=U1@EXAMPLE.COM",
    });
    expect(lookupOk.statusCode).toBe(200);
    expect(lookupOk.json()).toEqual({ id: u1.id, name: "User One", email: "u1@example.com" });

    const lookupMissing = await app.inject({
      method: "GET",
      url: "/internal/users/lookup?email=unknown@example.com",
    });
    expect(lookupMissing.statusCode).toBe(404);
    expect(lookupMissing.json().error).toBe("USER_NOT_FOUND");

    const batchOk = await app.inject({
      method: "GET",
      url: `/internal/users?ids=${u1.id},999999,${u2.id}`,
    });
    expect(batchOk.statusCode).toBe(200);
    expect(batchOk.json()).toEqual([
      { id: u1.id, name: "User One", email: "u1@example.com" },
      { id: u2.id, name: "User Two", email: "u2@example.com" },
    ]);

    const batchEmpty = await app.inject({ method: "GET", url: "/internal/users?ids=" });
    expect(batchEmpty.statusCode).toBe(400);
    expect(batchEmpty.json().error).toBe("VALIDATION_FAILED");

    const batchBad = await app.inject({ method: "GET", url: "/internal/users?ids=1,abc" });
    expect(batchBad.statusCode).toBe(400);
    expect(batchBad.json().error).toBe("VALIDATION_FAILED");

    const tooManyIds = Array.from({ length: 101 }, (_, i) => i + 1).join(",");
    const batchTooMany = await app.inject({
      method: "GET",
      url: `/internal/users?ids=${tooManyIds}`,
    });
    expect(batchTooMany.statusCode).toBe(400);
    expect(batchTooMany.json().error).toBe("VALIDATION_FAILED");
  });
});
