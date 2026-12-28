import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DAILY_THINK_LIMIT, DAILY_TOKEN_LIMIT } from "../../src/modules/billing/plans.ts";
import { extendReservation, reserveTokens, settleTokens, usedThinks } from "../../src/modules/billing/quota.ts";
import { sweepExpiredReservations } from "../../src/modules/billing/sweep.ts";
import { chat, chatUrl, recordOf, startWorkspace } from "../ai/helpers.ts";
import { callTools, gate, reply, scriptedModel, write } from "../ai/model.ts";
import { createActor, createProject, errorCode, startApp } from "../helpers.ts";

const LIMIT = DAILY_TOKEN_LIMIT.FREE;
// In the future, because every app a test starts sweeps up reservations that have expired.
const NOON = new Date("2099-03-10T12:00:00Z");

async function start() {
  const app = await startApp();
  const ada = await createActor(app);
  const { id: projectId } = await createProject(ada);
  const { prisma } = app;
  const reserve = async (tokens: number, now = NOON) => {
    const turnId = randomUUID();
    const request = { userId: ada.userId, projectId, turnId, model: "m", tokens };
    await reserveTokens(prisma, request, now);
    return turnId;
  };
  const settle = (turnId: string, promptTokens: number) =>
    settleTokens(prisma, turnId, {
      usage: { promptTokens, completionTokens: 0, thinkingTokens: 0, isEstimated: false },
      outcome: "COMPLETED",
    });
  const extend = (turnId: string, tokens: number) =>
    extendReservation(prisma, { userId: ada.userId, turnId, tokens });
  const row = (turnId: string) => prisma.usageLog.findUniqueOrThrow({ where: { turnId } });
  return { app, prisma, ada, projectId, reserve, settle, extend, row };
}

const exceeded = { code: "QUOTA_EXCEEDED", status: 429 };

describe("reserveTokens", () => {
  it("20 parallel reservations cannot exceed the limit", async () => {
    const { prisma, ada, reserve } = await start();
    const tokens = Math.floor(LIMIT / 5);
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => reserve(tokens)));
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(5);
    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toMatchObject(exceeded);
    }
    const { _sum } = await prisma.usageLog.aggregate({
      where: { userId: ada.userId },
      _sum: { reservedTokens: true },
    });
    expect(_sum.reservedTokens).toBe(tokens * 5);
  });

  it("waits for the lock on the user's row", async () => {
    const { prisma, ada, reserve } = await start();
    const [locked, holding] = [gate(), gate()];
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${ada.userId}::uuid FOR NO KEY UPDATE`;
      locked.open();
      await holding.opened;
    });
    await locked.opened;
    let done = false;
    const reservation = reserve(1).then(() => { done = true; });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(done).toBe(false);
    holding.open();
    await Promise.all([holder, reservation]);
    expect(done).toBe(true);
  });

  it("accepts exactly the limit, and not one token more", async () => {
    const { reserve } = await start();
    await expect(reserve(LIMIT + 1)).rejects.toMatchObject(exceeded);
    await reserve(LIMIT);
    await expect(reserve(1)).rejects.toMatchObject(exceeded);
  });

  it("gives back what a turn reserved but did not use", async () => {
    const { reserve, settle } = await start();
    await settle(await reserve(LIMIT), 10);
    await expect(reserve(LIMIT - 9)).rejects.toMatchObject(exceeded);
    await reserve(LIMIT - 10);
  });

  it("starts again at midnight UTC", async () => {
    const { reserve } = await start();
    await reserve(LIMIT, new Date("2099-03-10T23:59:59.999Z"));
    await expect(reserve(1, new Date("2099-03-10T23:59:59.999Z"))).rejects.toMatchObject(exceeded);
    await reserve(LIMIT, new Date("2099-03-11T00:00:00.000Z"));
  });

  it("counts each user separately, and a deleted project's usage still counts", async () => {
    const { app, ada, projectId, reserve } = await start();
    await reserve(LIMIT);
    await ada.send("DELETE", `/api/projects/${projectId}`);
    const again = { userId: ada.userId, projectId: null, turnId: randomUUID(), model: "m", tokens: 1 };
    await expect(reserveTokens(app.prisma, again, NOON)).rejects.toMatchObject(exceeded);
    const bob = await createActor(app);
    await reserveTokens(app.prisma, { ...again, userId: bob.userId }, NOON);
  });

  it.each([
    ["ACTIVE", true],
    ["TRIALING", true],
    ["CANCELED", false],
    ["UNPAID", false],
  ] as const)("a PRO subscription that is %s has the larger limit: %s", async (status, larger) => {
    const { prisma, ada, reserve } = await start();
    await prisma.subscription.update({ where: { userId: ada.userId }, data: { plan: "PRO", status } });
    const reservation = reserve(LIMIT + 1);
    if (larger) await reservation;
    else await expect(reservation).rejects.toMatchObject(exceeded);
  });
});

describe("messages that think", () => {
  const FREE = DAILY_THINK_LIMIT.FREE ?? Infinity;

  async function startThinking() {
    const { app, prisma, ada, projectId } = await start();
    const reserve = async (now = NOON) => {
      const turnId = randomUUID();
      const request = { userId: ada.userId, projectId, turnId, model: "m", tokens: 1, isThink: true };
      await reserveTokens(prisma, request, now);
      return turnId;
    };
    const end = (turnId: string, outcome: "COMPLETED" | "ABORTED" | "FAILED") => {
      const usage = { promptTokens: 1, completionTokens: 0, thinkingTokens: 0, isEstimated: false };
      return settleTokens(prisma, turnId, { usage, outcome });
    };
    const used = () => usedThinks(prisma, { userId: ada.userId, usageDate: NOON });
    return { app, prisma, ada, reserve, end, used };
  }

  it("are limited per day on FREE, also if they were stopped, until midnight UTC", async () => {
    const { reserve, end, used } = await startThinking();
    for (let i = 0; i < FREE; i++) await end(await reserve(), i % 2 === 0 ? "COMPLETED" : "ABORTED");
    expect(await used()).toBe(FREE);
    await expect(reserve()).rejects.toMatchObject({ ...exceeded, message: expect.stringContaining("Think") as string });
    await reserve(new Date("2099-03-11T00:00:00.000Z"));
  });

  it("do not count if they failed", async () => {
    const { reserve, end, used } = await startThinking();
    for (let i = 0; i <= FREE; i++) await end(await reserve(), "FAILED");
    expect(await used()).toBe(0);
    await reserve();
  });

  it("run one at a time, so two at once cannot both take the last one", async () => {
    const { reserve, end, used } = await startThinking();
    for (let i = 1; i < FREE; i++) await end(await reserve(), "COMPLETED");
    const results = await Promise.allSettled([reserve(), reserve(), reserve()]);
    const refused = results.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
    expect(refused).toHaveLength(2);
    for (const error of refused) expect(error).toMatchObject({ code: "GENERATION_IN_PROGRESS" });
    expect(await used()).toBe(FREE);
  });

  it("do not use up normal messages, and the other way round", async () => {
    const { prisma, ada, reserve, end } = await startThinking();
    const normal = () =>
      reserveTokens(prisma, { userId: ada.userId, projectId: null, turnId: randomUUID(), model: "m", tokens: 1 }, NOON);
    for (let i = 0; i <= FREE; i++) await normal();
    for (let i = 0; i < FREE; i++) await end(await reserve(), "COMPLETED");
    await normal();
  });

  it("have no limit of their own on PRO", async () => {
    const { prisma, ada, reserve, end } = await startThinking();
    await prisma.subscription.update({ where: { userId: ada.userId }, data: { plan: "PRO" } });
    for (let i = 0; i <= FREE; i++) await end(await reserve(), "COMPLETED");
  });
});

describe("extendReservation", () => {
  it("raises the reservation while there is room, and refuses beyond", async () => {
    const { reserve, extend, row } = await start();
    await reserve(LIMIT - 1000);
    const turnId = await reserve(100);
    expect(await extend(turnId, 1000)).toBe(true);
    expect(await row(turnId)).toMatchObject({ reservedTokens: 1000 });
    expect(await extend(turnId, 1001)).toBe(false);
    expect(await row(turnId)).toMatchObject({ reservedTokens: 1000 });
  });

  it("never lowers a reservation", async () => {
    const { reserve, extend, row } = await start();
    const turnId = await reserve(1000);
    expect(await extend(turnId, 10)).toBe(true);
    expect(await row(turnId)).toMatchObject({ reservedTokens: 1000 });
  });

  it("parallel extensions cannot exceed the limit", async () => {
    const { reserve, extend } = await start();
    const turns = await Promise.all(Array.from({ length: 10 }, () => reserve(10)));
    const share = Math.floor(LIMIT / 4);
    const granted = await Promise.all(turns.map((turnId) => extend(turnId, share)));
    expect(granted.filter(Boolean)).toHaveLength(3); // the other seven still hold 10 each
  });

  it("refuses a turn that was already settled", async () => {
    const { reserve, settle, extend } = await start();
    const turnId = await reserve(10);
    await settle(turnId, 5);
    expect(await extend(turnId, 20)).toBe(false);
  });
});

describe("settleTokens", () => {
  it("charges once, however often it is called", async () => {
    const { reserve, settle, row } = await start();
    const turnId = await reserve(1000);
    const results = await Promise.all([settle(turnId, 7), settle(turnId, 7), settle(turnId, 7)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await settle(turnId, 900)).toBe(false);
    expect(await row(turnId)).toMatchObject({ chargedTokens: 7, outcome: "COMPLETED" });
  });
});

describe("sweepExpiredReservations", () => {
  it("settles what a crash left behind at the reserved amount, and nothing else", async () => {
    const { prisma, reserve, settle, row } = await start();
    const now = new Date();
    const crashed = await reserve(500, new Date(now.getTime() - 60 * 60_000));
    const running = await reserve(500, now);
    const finished = await reserve(500, now);
    await settle(finished, 5);
    await prisma.usageLog.update({ where: { turnId: finished }, data: { expiresAt: new Date(0) } });

    await sweepExpiredReservations(prisma, now);
    expect(await row(crashed)).toMatchObject({
      outcome: "EXPIRED",
      chargedTokens: 500,
      isEstimated: true,
      settledAt: expect.any(Date) as Date,
    });
    expect(await row(running)).toMatchObject({ outcome: null, settledAt: null });
    expect(await row(finished)).toMatchObject({ outcome: "COMPLETED", chargedTokens: 5 });
    expect(await settle(crashed, 1)).toBe(false);
  });

  it("runs when the API starts", async () => {
    const { reserve, row } = await start();
    const crashed = await reserve(500, new Date(Date.now() - 60 * 60_000));
    await startApp();
    await expect.poll(async () => (await row(crashed)).outcome, { timeout: 5000 }).toBe("EXPIRED");
  });
});

describe("chat", () => {
  /** Leaves the user this many tokens for today. */
  async function leave(workspace: Awaited<ReturnType<typeof startWorkspace>>, tokens: number) {
    const { app, ada } = workspace;
    const turnId = randomUUID();
    const amount = LIMIT - tokens;
    const request = { userId: ada.userId, projectId: null, turnId, model: "m", tokens: amount };
    await reserveTokens(app.prisma, request);
  }

  it("gets 429 at the limit, without calling the model or blocking the project", async () => {
    const model = scriptedModel(reply());
    const workspace = await startWorkspace(model);
    const { ada, project } = workspace;
    await leave(workspace, 10);
    for (let i = 0; i < 2; i++) {
      const response = await ada.send("POST", chatUrl(project.id), { message: "Hi" });
      expect([response.statusCode, errorCode(response)]).toEqual([429, "QUOTA_EXCEEDED"]);
    }
    expect(model.doStreamCalls).toHaveLength(0);
    expect((await recordOf(workspace)).messages).toHaveLength(0);
  });

  it("holds a reservation while the model runs", async () => {
    const seen: (number | null | undefined)[] = [];
    const model = scriptedModel(async function* () {
      const [row] = (await recordOf(workspace)).usage;
      seen.push(row?.reservedTokens, row?.settledAt?.getTime() ?? null);
      yield* reply()({ prompt: [] });
    });
    const workspace = await startWorkspace(model);
    await chat(workspace.ada, workspace.project.id);
    expect(seen[0]).toBeGreaterThan(model.doStreamCalls[0]?.maxOutputTokens ?? Infinity);
    expect(seen[1]).toBeNull();
  });

  it("stops between steps when the quota runs out, keeps the work, and says so", async () => {
    const model = scriptedModel(callTools([write("a.ts", "x")], { input: 60_000, output: 10 }), reply());
    const workspace = await startWorkspace(model);
    await leave(workspace, 50_000);
    const events = await chat(workspace.ada, workspace.project.id);
    expect(model.doStreamCalls).toHaveLength(1);
    expect(events.at(-2)).toEqual({ event: "usage", data: { tokens: 60_010, wasCutShort: true, isOutOfTokens: true } });
    expect(events.at(-1)).toMatchObject({ event: "snapshot", data: { version: 2 } });
    const { messages, snapshots, usage } = await recordOf(workspace);
    expect(snapshots).toHaveLength(2);
    expect(messages.map(({ status }) => status)).toEqual(["COMPLETED", "COMPLETED"]);
    expect(usage).toMatchObject([{ outcome: "COMPLETED", chargedTokens: 60_010, isEstimated: false }]);
    const listed = await workspace.ada.send("GET", `/api/projects/${workspace.project.id}/messages`);
    expect(listed.json<unknown[]>()[0]).toMatchObject({ wasCutShort: true, isOutOfTokens: true });
  });

  it("extends the reservation before a step that needs more", async () => {
    const reserved: (number | undefined)[] = [];
    const look = async () => {
      reserved.push((await recordOf(workspace)).usage[0]?.reservedTokens);
    };
    const model = scriptedModel(
      async function* () {
        await look();
        yield* callTools([write("a.ts", "x")], { input: 90_000, output: 10 })({ prompt: [] });
      },
      async function* () {
        await look();
        yield* reply()({ prompt: [] });
      },
    );
    const workspace = await startWorkspace(model);
    await chat(workspace.ada, workspace.project.id);
    // What was used, and then the next step: the same prompt again and a full reply.
    expect(reserved[1]).toBeGreaterThan(180_000);
    expect(reserved[1]).toBeGreaterThan(reserved[0] ?? Infinity);
  });
});
