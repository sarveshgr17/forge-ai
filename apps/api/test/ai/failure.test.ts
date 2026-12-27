import { DomainError } from "@forge/shared";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { createActor, setRole, uniqueContent } from "../helpers.ts";
import { chat, openChat, readContent, recordOf, settled, startWorkspace, type Workspace } from "./helpers.ts";
import { callTools, finish, gate, reply, scriptedModel, text, write } from "./model.ts";

const SECRET = "key=sk-secret";

async function expectFailed(workspace: Workspace) {
  const { messages, usage, snapshots } = await recordOf(workspace);
  expect(snapshots).toHaveLength(1);
  expect(messages).toMatchObject([
    { role: "USER", status: "FAILED" },
    { role: "ASSISTANT", status: "FAILED", snapshotId: null },
  ]);
  expect(usage).toMatchObject([{ outcome: "FAILED", settledAt: expect.any(Date) as Date }]);
  return { messages, usage };
}

describe("when the provider fails", () => {
  it("midway: reports it without internals, discards the files and charges what was used", async () => {
    const workspace = await startWorkspace(
      scriptedModel(callTools([write("half.ts", "x")], { input: 500, output: 40 }), () => [
        ...text("Next"),
        { type: "error", error: new Error(SECRET) },
      ]),
    );
    const { ada, project } = workspace;
    const events = await chat(ada, project.id);
    expect(events.at(-1)).toMatchObject({ event: "error", data: { code: "AI_PROVIDER_FAILED" } });
    expect(events.filter(({ event }) => event === "error")).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(SECRET);
    const { usage: [usage] } = await expectFailed(workspace);
    expect(usage?.promptTokens).toBeGreaterThan(500);
    expect(await readContent(workspace, "half.ts")).toBeUndefined();
  });

  it("before answering: charges nothing", async () => {
    const model = new MockLanguageModelV4({ doStream: () => Promise.reject(new Error(SECRET)) });
    const workspace = await startWorkspace(model);
    const events = await chat(workspace.ada, workspace.project.id);
    expect(events).toMatchObject([{ event: "error", data: { code: "AI_PROVIDER_FAILED" } }]);
    expect((await expectFailed(workspace)).usage).toMatchObject([{ chargedTokens: 0 }]);
  });

  it.each(["length", "content-filter", "error", "other"] as const)(
    "by stopping early (%s): does not commit half a turn",
    async (reason) => {
      const workspace = await startWorkspace(
        scriptedModel(callTools([write("half.ts", "x")]), () => [...text("And"), finish(reason)]),
      );
      const events = await chat(workspace.ada, workspace.project.id);
      expect(events.at(-1)).toMatchObject({ event: "error", data: { code: "AI_PROVIDER_FAILED" } });
      await expectFailed(workspace);
    },
  );

  it("by dropping the connection midway", async () => {
    const workspace = await startWorkspace(
      scriptedModel(callTools([write("half.ts", "x")]), () => text("And th")),
    );
    const events = await chat(workspace.ada, workspace.project.id);
    expect(events.at(-1)?.event).toBe("error");
    await expectFailed(workspace);
  });
});

describe("when the commit fails", () => {
  const steps = () => scriptedModel(callTools([write("a.ts", uniqueContent())]), reply());

  it("because storage is down: leaves no snapshot, and settles", async () => {
    const workspace = await startWorkspace(steps());
    vi.spyOn(workspace.app.blobs, "put").mockRejectedValue(
      new DomainError("SERVICE_UNAVAILABLE", "File storage is unavailable. Try again."),
    );
    const events = await chat(workspace.ada, workspace.project.id);
    expect(events.at(-1)).toMatchObject({ event: "error", data: { code: "SERVICE_UNAVAILABLE" } });
    const { usage } = await expectFailed(workspace);
    expect(usage).toMatchObject([{ promptTokens: 200, completionTokens: 40, isEstimated: false }]);
  });

  it("because the user lost edit rights during the turn", async () => {
    const paused = gate();
    const workspace = await startWorkspace(
      scriptedModel(callTools([write("a.ts", uniqueContent())]), async function* () {
        yield* text("Wait");
        await paused.opened;
        yield finish();
      }),
    );
    const { app, project } = workspace;
    const bob = await createActor(app);
    await setRole(app, project.id, bob, "EDITOR");
    const stream = await openChat({ ...workspace, ada: bob });
    await stream.until(({ event }) => event === "message");
    await app.prisma.projectMember.updateMany({
      where: { projectId: project.id, userId: bob.userId },
      data: { role: "VIEWER" },
    });
    paused.open();
    await stream.ended;
    expect(stream.events().at(-1)).toMatchObject({ event: "error", data: { code: "FORBIDDEN" } });
    await expectFailed(workspace);
  });

  it("because the project was deleted: the tokens are still charged", async () => {
    const paused = gate();
    const workspace = await startWorkspace(
      scriptedModel(async function* () {
        yield* text("Wait");
        await paused.opened;
        yield finish("stop", { input: 70, output: 7 });
      }),
    );
    const { app, ada, project } = workspace;
    const stream = await openChat(workspace);
    await stream.until(({ event }) => event === "message");
    expect((await ada.send("DELETE", `/api/projects/${project.id}`)).statusCode).toBe(204);
    paused.open();
    await stream.ended;
    expect(stream.events().at(-1)).toMatchObject({ event: "error", data: { code: "NOT_FOUND" } });
    const usage = await app.prisma.usageLog.findMany({ where: { userId: ada.userId } });
    expect(usage).toMatchObject([{ projectId: null, outcome: "FAILED", chargedTokens: 77 }]);
  });
});

it("a failed turn does not block the next one", async () => {
  const workspace = await startWorkspace(
    scriptedModel(() => [{ type: "error", error: new Error("x") }], reply("Better.")),
  );
  await chat(workspace.ada, workspace.project.id);
  const events = await chat(workspace.ada, workspace.project.id);
  expect(events).toEqual([
    { event: "message", data: { delta: "Better." } },
    { event: "usage", data: { tokens: 120 } },
  ]);
  const { messages } = await settled(workspace);
  expect(messages.map(({ seq, status }) => [seq, status])).toEqual([
    [1, "FAILED"], [2, "FAILED"], [3, "COMPLETED"], [4, "COMPLETED"],
  ]);
});
