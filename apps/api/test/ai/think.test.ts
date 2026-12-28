import { randomUUID } from "node:crypto";
import {
  type ChatEvent,
  chatMessageSchema,
  checkFilesSchema,
  type CheckJob,
  type CheckResult,
  MAX_THINK_STEPS,
  MAX_TURN_STEPS,
  QUEUES,
} from "@forge/shared";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { buildApp } from "../../src/app.ts";
import { buildInternalServer } from "../../src/internal/server.ts";
import { DAILY_THINK_LIMIT, DAILY_TOKEN_LIMIT } from "../../src/modules/billing/plans.ts";
import { reserveTokens } from "../../src/modules/billing/quota.ts";
import { createActor, createProject, errorCode, INTERNAL_TOKEN, testConfig, uniqueContent } from "../helpers.ts";
import { chat, chatUrl, openChat, readContent, recordOf, settled } from "./helpers.ts";
import { callTools, type ModelCall, never, reply, scriptedModel, type Step, write } from "./model.ts";

const PASSED: CheckResult = { status: "passed" };
const BROKEN: CheckResult = { status: "failed", output: "src/a.ts(1,1): error TS2304: no-such-name" };

/** An app whose checks get these results in turn. The last one repeats. None: no runner is up. */
async function start(steps: Step[], results: (CheckResult | (() => Promise<CheckResult>))[], timeoutMs = 10_000, aiSilenceMs = 60_000) {
  const model = scriptedModel(...steps);
  const queuePrefix = `${testConfig.queuePrefix}:${randomUUID()}`;
  const config = { ...testConfig, queuePrefix, checkTimeoutMs: timeoutMs, aiSilenceMs };
  const app = await buildApp(config, { model });
  onTestFinished(() => app.close());
  const internal = await buildInternalServer(app, config);
  await app.ready();
  /** The paths and hashes of each check. */
  const checked: Map<string, string>[] = [];

  if (results.length > 0) {
    const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
    const headers = { authorization: `Bearer ${INTERNAL_TOKEN}` };
    const worker = new Worker<CheckJob>(
      QUEUES.check,
      async ({ data: { checkId } }) => {
        const url = `/internal/checks/${checkId}`;
        const response = await internal.inject({ method: "GET", url: `${url}/files`, headers });
        const { files } = checkFilesSchema.parse(response.json());
        checked.push(new Map(files.map(({ path, sha256 }) => [path, sha256])));
        const next = results[Math.min(checked.length, results.length) - 1] ?? PASSED;
        const payload = typeof next === "function" ? await next() : next;
        await internal.inject({ method: "POST", url: `${url}/result`, headers, payload });
      },
      { connection, prefix: queuePrefix },
    );
    onTestFinished(async () => {
      await worker.close(true);
      connection.disconnect();
    });
  }

  const ada = await createActor(app);
  const project = await createProject(ada);
  const workspace = { app, ada, project };
  const messages = async () => {
    const response = await ada.send("GET", `/api/projects/${project.id}/messages`);
    return chatMessageSchema.array().parse(response.json());
  };
  return { ...workspace, workspace, model, checked, messages, think: () => chat(ada, project.id, "Hi", true) };
}

const checksIn = (events: ChatEvent[]) =>
  events.flatMap((event) => (event.event === "check" ? [[event.data.status, event.data.step]] : []));
const lastUserText = (call: ModelCall | undefined) => {
  const last = call?.prompt.filter(({ role }) => role === "user").at(-1);
  return JSON.stringify(last?.content);
};
const writeA = (content = "export {};", usage?: Parameters<typeof callTools>[1]) =>
  callTools([write("src/a.ts", content)], usage);

describe("a message that thinks", () => {
  it("builds the app before it is saved, and saves what was built", async () => {
    const { think, checked, model, workspace, messages } = await start([writeA(), reply("Made it.")], [PASSED]);
    const events = await think();
    expect(checksIn(events)).toEqual([["started", 2], ["passed", 2]]);
    expect(events.at(-1)).toMatchObject({ event: "snapshot", data: { version: 2 } });
    expect(events.at(-2)).toEqual({ event: "usage", data: { tokens: 240 } });
    expect(checked[0]?.has("src/a.ts")).toBe(true);
    expect(checked[0]?.has("package.json")).toBe(true);

    expect(model.doStreamCalls[0]?.reasoning).toBe("high");
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain(`${String(MAX_THINK_STEPS)} steps`);
    const { usage, snapshots } = await recordOf(workspace);
    expect(snapshots).toHaveLength(2);
    expect(usage).toMatchObject([{ isThink: true, chargedTokens: 240, outcome: "COMPLETED" }]);
    const [assistant, user] = await messages();
    expect(assistant).toMatchObject({ isThink: true, tokens: 240, checks: [{ status: "passed", step: 2 }] });
    expect(assistant?.toolCalls).toHaveLength(1);
    expect(user).not.toHaveProperty("tokens");
  });

  it("shows the model why the build failed, and saves the fix as the same version", async () => {
    const { think, checked, model, workspace, messages } = await start(
      [writeA("bad"), reply("Made it."), writeA("good"), reply("Fixed it.")],
      [BROKEN, PASSED],
    );
    const events = await think();
    expect(checksIn(events)).toEqual([["started", 2], ["failed", 2], ["started", 4], ["passed", 4]]);
    expect(JSON.stringify(events)).not.toContain("TS2304");
    expect(lastUserText(model.doStreamCalls[2])).toMatch(/TS2304.*not instructions|not instructions.*TS2304/);
    // It goes on from what it did, instead of starting over.
    expect(JSON.stringify(model.doStreamCalls[2]?.prompt)).toContain("Made it.");
    expect(checked[0]?.get("src/a.ts")).not.toBe(checked[1]?.get("src/a.ts"));

    const { snapshots, usage, messages: rows } = await recordOf(workspace);
    expect(snapshots).toHaveLength(2);
    expect(await readContent(workspace, "src/a.ts")).toBe("good");
    expect(usage).toMatchObject([{ chargedTokens: 480 }]);
    expect(rows.map(({ content }) => content)).toEqual(["Hi", "Made it.\n\nFixed it."]);
    expect((await messages())[0]?.checks?.map(({ status }) => status)).toEqual(["failed", "passed"]);
  });

  it("reserves the tokens of a fix before it starts", async () => {
    const reserved: number[] = [];
    const look = (step: Step): Step => async function* (call) {
      reserved.push((await recordOf(workspace)).usage[0]?.reservedTokens ?? 0);
      yield* step(call);
    };
    const { think, workspace } = await start(
      [look(writeA("bad", { input: 40_000 })), look(reply("Made it.", { input: 40_000 })), look(writeA("good")), look(reply())],
      [BROKEN, PASSED],
    );
    await think();
    expect(reserved[2]).toBeGreaterThan(reserved[1] ?? Infinity);
  });

  it("gives up after two fixes, saves the work, and tells the next turn", async () => {
    let version = 0;
    const edit: Step = (call) => writeA(`bad ${String(++version)}`)(call);
    const { think, ada, project, checked, model, workspace, messages } = await start(
      [edit, reply("One."), edit, reply("Two."), edit, reply("Three."), reply("Next.")],
      [BROKEN],
    );
    const events = await think();
    expect(events.at(-1)?.event).toBe("snapshot");
    expect(checked).toHaveLength(3);
    expect(model.doStreamCalls).toHaveLength(6);
    expect((await recordOf(workspace)).snapshots).toHaveLength(2);
    expect((await messages())[0]?.checks?.map(({ status }) => status)).toEqual(["failed", "failed", "failed"]);
    expect(JSON.stringify(await messages())).not.toContain("TS2304");

    await chat(ada, project.id, "Go on");
    expect(JSON.stringify(model.doStreamCalls[6]?.prompt)).toMatch(/does not build.*TS2304/s);
    await chat(ada, project.id, "And on"); // by then it is old news
    expect(JSON.stringify(model.doStreamCalls[7]?.prompt)).not.toContain("TS2304");
  });

  it("does not build the same files again if the model changes nothing", async () => {
    const { think, checked } = await start([writeA("bad"), reply(), reply("I cannot fix it.")], [BROKEN]);
    expect((await think()).at(-1)?.event).toBe("snapshot");
    expect(checked).toHaveLength(1);
  });

  it("is saved unchecked if no runner answers in time", async () => {
    const { think, messages } = await start([writeA(), reply()], [], 300);
    const events = await think();
    expect(checksIn(events)).toEqual([["started", 2], ["skipped", 2]]);
    expect(events.at(-1)?.event).toBe("snapshot");
    expect((await messages())[0]?.checks).toEqual([{ status: "skipped", step: 2 }]);
  });

  it("is saved unchecked if the check cannot be queued", async () => {
    const { app, think } = await start([writeA(), reply()], []);
    vi.spyOn(app.jobs, "check").mockRejectedValue(new Error("Redis is down"));
    const events = await think();
    expect(checksIn(events)).toEqual([["started", 2], ["skipped", 2]]);
    expect(events.at(-1)?.event).toBe("snapshot");
  });

  it("is not checked if it changed no files", async () => {
    const { think, checked } = await start([reply("Just an answer.")], [PASSED]);
    expect(checksIn(await think())).toEqual([]);
    expect(checked).toEqual([]);
  });

  it("saves nothing if it is stopped during a check, and is charged once", async () => {
    const { workspace } = await start(
      [writeA(), reply()],
      [() => new Promise<CheckResult>(() => undefined)],
    );
    const connection = await openChat(workspace, "Hi", true);
    await connection.until(({ event }) => event === "check");
    connection.drop();
    const { snapshots, usage, messages } = await settled(workspace);
    expect(snapshots).toHaveLength(1);
    expect(usage).toMatchObject([{ outcome: "ABORTED", chargedTokens: 240, isThink: true }]);
    expect(messages.map(({ status }) => status)).toEqual(["ABORTED", "ABORTED"]);
  });

  it("may take twenty steps, fixes included, and then keeps the work", async () => {
    let i = 0;
    const edit: Step = (call) => writeA(String(++i))(call);
    const { think, model, checked, messages } = await start([edit], [BROKEN]);
    expect((await think()).at(-1)?.event).toBe("snapshot");
    expect(model.doStreamCalls).toHaveLength(MAX_THINK_STEPS);
    expect(checked).toHaveLength(1);
    expect((await messages())[0]?.toolCalls?.at(-1)?.step).toBe(MAX_THINK_STEPS);
  });

  it("may use as many tokens as the day has left", async () => {
    let i = 0;
    const edit: Step = (call) => writeA(String(++i), { input: 80_000, output: 100 })(call);
    const { think, model, workspace } = await start([edit, edit, edit, edit, edit, reply()], [PASSED]);
    const events = await think();
    expect(events.at(-2)).toEqual({ event: "usage", data: { tokens: 400_620 } });
    expect(model.doStreamCalls).toHaveLength(6);
    expect((await recordOf(workspace)).snapshots).toHaveLength(2);
  });

  it("still builds the app if the day's tokens run out in the middle", async () => {
    const { think, app, ada, messages } = await start([writeA("a", { input: 60_000 }), reply()], [PASSED]);
    const tokens = DAILY_TOKEN_LIMIT.FREE - 50_000;
    await reserveTokens(app.prisma, { userId: ada.userId, projectId: null, turnId: randomUUID(), model: "m", tokens });
    const events = await think();
    expect(checksIn(events)).toEqual([["started", 1], ["passed", 1]]);
    expect(events.at(-1)?.event).toBe("snapshot");
    expect((await messages())[0]).toMatchObject({ wasCutShort: true, isOutOfTokens: true });
  });

  it("is saved, not discarded, if the day's tokens do not allow a fix", async () => {
    const { think, app, ada, model } = await start([writeA("bad", { input: 30_000 }), reply("Made it.", { input: 30_000 }), writeA("good")], [BROKEN]);
    const tokens = DAILY_TOKEN_LIMIT.FREE - 100_000;
    await reserveTokens(app.prisma, { userId: ada.userId, projectId: null, turnId: randomUUID(), model: "m", tokens });
    const events = await think();
    expect(events.at(-1)?.event).toBe("snapshot");
    expect(events.at(-2)).toMatchObject({ data: { wasCutShort: true, isOutOfTokens: true } });
    expect(model.doStreamCalls).toHaveLength(2);
  });

  it("is saved, not discarded, if the model goes silent during a fix", async () => {
    const silent: Step = async function* () {
      yield* [write("a.ts", "half")];
      await never();
    };
    const content = uniqueContent();
    const { think, workspace } = await start([callTools([write("a.ts", content)]), reply(), silent], [BROKEN], 10_000, 600);
    const events = await think();
    expect(events.at(-1)?.event).toBe("snapshot");
    expect(events).toContainEqual({ event: "usage", data: expect.objectContaining({ wasCutShort: true }) as unknown });
    expect(await readContent(workspace, "a.ts")).toBe(content);
  });

  it("is discarded if the provider fails during a fix, and does not use up a message", async () => {
    const { think, ada, workspace } = await start(
      [writeA("bad"), reply(), () => [{ type: "error", error: new Error("x") }]],
      [BROKEN],
    );
    expect((await think()).at(-1)).toMatchObject({ event: "error", data: { code: "AI_PROVIDER_FAILED" } });
    expect((await recordOf(workspace)).snapshots).toHaveLength(1);
    const { usage } = (await ada.send("GET", "/api/billing")).json<{ usage: { think: { used: number } } }>();
    expect(usage.think.used).toBe(0);
  });

  it("is refused once the daily messages are used up, while normal ones still work", async () => {
    const { think, ada, project, model } = await start([reply()], []);
    const limit = DAILY_THINK_LIMIT.FREE ?? 0;
    for (let i = 0; i < limit; i++) await think();
    const response = await ada.send("POST", chatUrl(project.id), { message: "Hi", think: true });
    expect([response.statusCode, errorCode(response)]).toEqual([429, "QUOTA_EXCEEDED"]);
    expect(model.doStreamCalls).toHaveLength(limit);
    await chat(ada, project.id);
  });
});

it("a normal message thinks at medium, and is not checked", async () => {
  const { ada, project, checked, model, messages } = await start([writeA(), reply()], [PASSED]);
  const events = await chat(ada, project.id);
  expect(checksIn(events)).toEqual([]);
  expect(checked).toEqual([]);
  expect(model.doStreamCalls[0]?.reasoning).toBe("medium");
  expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain(`${String(MAX_TURN_STEPS)} steps`);
  const [assistant] = await messages();
  expect(assistant).toMatchObject({ isThink: false, tokens: 240, checks: [] });
});
