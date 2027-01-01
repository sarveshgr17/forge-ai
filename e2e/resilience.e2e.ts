import { Queue } from "bullmq";
import { Redis } from "ioredis";
import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { services } from "../tests/infra/config.ts";
import { startInstance } from "./instance.ts";
import { apiUrl, resourcesOf, routeOf, serviceContainer, signUp, signUpVerified } from "./stack.ts";

// What is left when a process is killed, with no chance to clean up. The tests run at the same
// time, because both mostly wait, and neither uses what the other one kills.

const redis = new Redis(services.redisUrl, { maxRetriesPerRequest: null });
const jobs = new Queue("deploy", { connection: redis, prefix: "forge:jobs" });
const db = new pg.Client({ connectionString: services.databaseUrl });

beforeAll(() => db.connect());
afterAll(async () => {
  await jobs.close();
  redis.disconnect();
  await db.end();
});

it.concurrent("an API killed in the middle of an AI turn: the project is free again, and the tokens are charged", async () => {
  const instance = await startInstance();
  try {
    const user = await signUp(instance.url);
    const project = await user.createProject();
    const head = await user.head(project.id);

    const chat = await user.call("POST", `/api/projects/${project.id}/chat/stream`, { message: "[hang]" });
    const reader = chat.body?.getReader();
    const read = async () => {
      const chunk = await reader?.read();
      if (!chunk || chunk.done) throw new Error("The stream has ended");
      return new TextDecoder().decode(chunk.value as Uint8Array);
    };
    let seen = "";
    while (!seen.includes("event: message")) seen += await read();
    await instance.api.kill();
    await expect((async () => { for (;;) await read(); })()).rejects.toThrow();

    // The API of Compose takes over. It has another key, so the user signs in there.
    const login = await fetch(`${apiUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: user.email, password: user.password }),
    });
    const { accessToken } = (await login.json()) as { accessToken: string };
    const save = () =>
      fetch(`${apiUrl}/api/projects/${project.id}/files`, {
        method: "PUT",
        headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ path: "a.ts", content: "export {};\n", baseSnapshotId: head.id }),
      });
    const blocked = await save();
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: { code: "GENERATION_IN_PROGRESS" } });
    // The lock lives for 30 seconds. That this works also shows that the turn moved no head.
    await vi.waitFor(async () => { expect((await save()).status).toBe(200); }, { timeout: 40_000, interval: 1000 });

    const usage = async () => {
      const { rows } = await db.query<{ outcome: string | null; reserved: number; charged: number; isEstimated: boolean }>(
        `SELECT "outcome", "reservedTokens" AS "reserved", "chargedTokens" AS "charged", "isEstimated"
         FROM "UsageLog" WHERE "projectId" = $1`,
        [project.id],
      );
      expect(rows).toHaveLength(1);
      return rows[0];
    };
    const open = await usage();
    expect(open).toMatchObject({ outcome: null, charged: 0 });
    // As if 15 minutes had passed. The API looks every minute.
    await db.query(`UPDATE "UsageLog" SET "expiresAt" = now() WHERE "projectId" = $1`, [project.id]);
    await vi.waitFor(async () => {
      expect(await usage()).toEqual({ outcome: "EXPIRED", reserved: open?.reserved, charged: open?.reserved, isEstimated: true });
    }, { timeout: 75_000, interval: 1000 });
  } finally {
    await instance.close();
  }
});

it.concurrent("a runner killed in the middle of two deploys: one goes on, and one that expired leaves nothing", async ({ onTestFinished }) => {
  const user = await signUpVerified();
  const [resumed, expired] = await Promise.all([user.createProject(), user.createProject()]);
  onTestFinished(async () => {
    await Promise.all([resumed, expired].map((project) => user.call("DELETE", `/api/projects/${project.id}`)));
  });
  const [firstJob, secondJob] = await Promise.all([user.startDeploy(resumed.id), user.startDeploy(expired.id)]);
  const sessions = async () => {
    const { rows } = await db.query<{ id: string; projectId: string; slug: string; status: string }>(
      `SELECT "id", "projectId", "slug", "status" FROM "SandboxSession" WHERE "projectId" = ANY($1)`,
      [[resumed.id, expired.id]],
    );
    return rows;
  };
  const interrupt = async () => {
    await vi.waitFor(async () => {
      expect((await sessions()).map(({ status }) => status)).toEqual(["INSTALLING", "INSTALLING"]);
    }, { timeout: 60_000, interval: 50 });

    const { container: runner } = await serviceContainer("runner");
    await runner.kill();
    let gone: { id: string; slug: string } | undefined;
    try {
      gone = (await sessions()).find(({ projectId }) => projectId === expired.id);
      if (!gone) throw new Error("No session");
      expect(await resourcesOf(gone.id)).toHaveLength(2); // a container and a network, with nobody to remove them
      await db.query(`UPDATE "SandboxSession" SET "expiresAt" = now() WHERE "id" = $1`, [gone.id]);
    } finally {
      await runner.start();
      await vi.waitFor(async () => {
        expect((await runner.inspect()).State.Health?.Status).toBe("healthy");
      }, { timeout: 60_000, interval: 250 });
    }
    return gone;
  };

  // The streams come from the API, and so outlive the runner.
  const [first, second, gone] = await Promise.all([
    user.followDeploy(resumed.id, firstJob),
    user.followDeploy(expired.id, secondJob),
    interrupt(),
  ]);
  expect(first.map(({ event }) => event)).toEqual(["queued", "provisioning", "syncing", "installing", "ready"]);
  expect(second.at(-1)).toMatchObject({ event: "failed", data: { message: "This preview has expired." } });

  // The job of the expired one has run again by now, or soon will. It must not bring it back.
  const { id, slug } = gone;
  await vi.waitFor(async () => { expect(await resourcesOf(id)).toEqual([]); }, { timeout: 60_000, interval: 250 });
  await vi.waitFor(async () => {
    expect(await jobs.getJobState(secondJob)).toMatch(/completed|failed/);
  }, { timeout: 90_000, interval: 500 });
  expect(await resourcesOf(id)).toEqual([]);
  expect(await routeOf(redis, slug)).toBeUndefined();
  expect((await sessions()).find((session) => session.id === id)?.status).toBe("EXPIRED");
});
