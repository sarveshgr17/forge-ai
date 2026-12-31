import type { ChatEvent } from "@forge/shared";
import { describe, expect, it, onTestFinished } from "vitest";
import { buildApp } from "../../src/app.ts";
import { createActor, createProject, errorCode, headOf, startApp, testConfig, uniqueContent } from "../helpers.ts";
import { chat, chatUrl, readContent, recordOf, startWorkspace } from "./helpers.ts";
import { callTools, finish, reply, scriptedModel, text, toolCall, write } from "./model.ts";

describe("a turn that writes files", () => {
  it("streams its events in order, and commits one snapshot with both messages", async () => {
    const [a, b] = [uniqueContent(), uniqueContent()];
    const model = scriptedModel(
      () => [...text("On ", "it."), write("src/a.ts", a), write("src/b.ts", b), finish("tool-calls")],
      callTools([toolCall("delete_file", { path: "src/App.tsx" })]),
      reply("Finished."),
    );
    const workspace = await startWorkspace(model);
    const { ada, project } = workspace;
    const events = await chat(ada, project.id, "Add two files");

    const { messages, snapshots, usage } = await recordOf(workspace);
    expect(snapshots.map(({ version, source }) => [version, source])).toEqual([[1, "SEED"], [2, "AI"]]);
    const snapshotId = snapshots[1]?.id ?? "";
    const id = expect.any(String) as string;
    const tool = (step: number, name: string, path: string, status: string) => ({
      event: "tool",
      data: { toolCallId: id, name, status, step, paths: [path] },
    });
    // Both calls of the first step arrive before either of them runs.
    expect(events).toEqual([
      { event: "message", data: { delta: "On " } },
      { event: "message", data: { delta: "it." } },
      tool(1, "write_file", "src/a.ts", "started"),
      tool(1, "write_file", "src/b.ts", "started"),
      { event: "file", data: { action: "write", path: "src/a.ts", content: a } },
      tool(1, "write_file", "src/a.ts", "completed"),
      { event: "file", data: { action: "write", path: "src/b.ts", content: b } },
      tool(1, "write_file", "src/b.ts", "completed"),
      tool(2, "delete_file", "src/App.tsx", "started"),
      { event: "file", data: { action: "delete", path: "src/App.tsx" } },
      tool(2, "delete_file", "src/App.tsx", "completed"),
      { event: "message", data: { delta: "\n\nFinished." } },
      { event: "usage", data: { tokens: usage[0]?.chargedTokens } },
      { event: "snapshot", data: { snapshotId, version: 2 } },
    ]);

    expect(messages).toMatchObject([
      { seq: 1, role: "USER", status: "COMPLETED", content: "Add two files", authorId: ada.userId },
      { seq: 2, role: "ASSISTANT", status: "COMPLETED", content: "On it.\n\nFinished.", snapshotId },
    ]);
    expect(messages[0]?.turnId).toBe(messages[1]?.turnId);
    expect(messages[1]?.toolCalls).toEqual([
      { name: "write_file", paths: ["src/a.ts"], status: "completed", step: 1 },
      { name: "write_file", paths: ["src/b.ts"], status: "completed", step: 1 },
      { name: "delete_file", paths: ["src/App.tsx"], status: "completed", step: 2 },
    ]);
    expect(usage).toMatchObject([{ turnId: messages[0]?.turnId, outcome: "COMPLETED" }]);

    const head = await headOf(ada, project.id);
    expect(head.id).toBe(snapshotId);
    expect(head.files.map((file) => file.path)).not.toContain("src/App.tsx");
    expect(await readContent(workspace, "src/a.ts")).toBe(a);
    expect(await readContent(workspace, "src/b.ts")).toBe(b);
  });

  it("answers as an event stream that proxies do not buffer", async () => {
    const { ada, project } = await startWorkspace(scriptedModel(reply()));
    const response = await ada.send("POST", chatUrl(project.id), { message: "Hi" });
    expect(response.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
    expect(response.headers["cache-control"]).toBe("no-cache, no-transform");
    expect(response.headers["x-accel-buffering"]).toBe("no");
  });

  it("stops after 10 steps, and keeps the work", async () => {
    const model = scriptedModel((call) => [
      write("count.txt", String(call.prompt.length)),
      finish("tool-calls"),
    ]);
    const workspace = await startWorkspace(model);
    const events = await chat(workspace.ada, workspace.project.id);
    expect(model.doStreamCalls).toHaveLength(10);
    expect(events.at(-1)?.event).toBe("snapshot");
    expect((await recordOf(workspace)).snapshots).toHaveLength(2);
  });
});

describe("the paths of a tool call", () => {
  const toolEvents = (events: ChatEvent[]) => events.flatMap(({ event, data }) => (event === "tool" ? [data] : []));

  it("follow the start of a call whose arguments were still being written", async () => {
    const input = JSON.stringify({ paths: ["index.html"] });
    const model = scriptedModel(
      () => [
        { type: "tool-input-start", id: "c", toolName: "read_files" },
        { type: "tool-input-delta", id: "c", delta: input },
        { type: "tool-input-end", id: "c" },
        { type: "tool-call", toolCallId: "c", toolName: "read_files", input },
        finish("tool-calls"),
      ],
      reply(),
    );
    const { ada, project } = await startWorkspace(model);
    const call = { toolCallId: "c", name: "read_files", step: 1 };
    expect(toolEvents(await chat(ada, project.id))).toEqual([
      { ...call, status: "started" },
      { ...call, status: "started", paths: ["index.html"] },
      { ...call, status: "completed", paths: ["index.html"] },
    ]);
  });

  it("leave out files that could not be read", async () => {
    const model = scriptedModel(
      callTools([toolCall("read_files", { paths: ["index.html", "nope.ts"] })]),
      callTools([toolCall("read_files", { paths: ["nope.ts"] })]),
      reply(),
    );
    const workspace = await startWorkspace(model);
    const ended = toolEvents(await chat(workspace.ada, workspace.project.id))
      .filter(({ status }) => status === "completed");
    expect(ended.map(({ paths }) => paths)).toEqual([["index.html"], []]);
    expect((await recordOf(workspace)).messages[1]?.toolCalls).toMatchObject([{ paths: ["index.html"] }, { paths: [] }]);
  });

  it("are what the model asked for if the call failed", async () => {
    const model = scriptedModel(callTools([write("../x.ts", "x"), toolCall("delete_file", { path: "nope.ts" })]), reply());
    const { ada, project } = await startWorkspace(model);
    const ended = toolEvents(await chat(ada, project.id)).filter(({ status }) => status !== "started");
    expect(ended).toMatchObject([
      { status: "failed", paths: ["../x.ts"] },
      { status: "failed", paths: ["nope.ts"] },
    ]);
  });
});

describe("a turn that changes nothing", () => {
  it.each([
    ["writes no files", [reply("Hello!")]],
    [
      "undoes its own changes",
      [
        callTools([write("new.ts", "x")]),
        callTools([toolCall("delete_file", { path: "new.ts" })]),
        reply(),
      ],
    ],
  ])("creates no snapshot when it %s", async (_label, steps) => {
    const workspace = await startWorkspace(scriptedModel(...steps));
    const events = await chat(workspace.ada, workspace.project.id);
    expect(events.map(({ event }) => event)).not.toContain("snapshot");
    expect(events.map(({ event }) => event)).not.toContain("error");
    const { snapshots, messages } = await recordOf(workspace);
    expect(snapshots).toHaveLength(1);
    expect(messages).toMatchObject([
      { status: "COMPLETED" },
      { status: "COMPLETED", snapshotId: null },
    ]);
  });
});

describe("the message", () => {
  it.each([
    ["empty", "", 400],
    ["1 character", "x", 200],
    ["8,000 characters", "x".repeat(8000), 200],
    ["8,001 characters", "x".repeat(8001), 400],
    ["a character Postgres cannot store", "a\0b", 400],
    ["broken Unicode", "\ud800", 400],
  ])("%s: %#", async (_label, message, status) => {
    const model = scriptedModel(reply());
    const { app, ada, project } = await startWorkspace(model);
    const response = await ada.send("POST", chatUrl(project.id), { message });
    expect(response.statusCode).toBe(status);
    if (status === 400) {
      expect(errorCode(response)).toBe("VALIDATION_FAILED");
      expect(model.doStreamCalls).toHaveLength(0);
      expect(await app.prisma.usageLog.count({ where: { projectId: project.id } })).toBe(0);
    }
  });
});

it("strips characters that Postgres cannot store from what the model says", async () => {
  const workspace = await startWorkspace(scriptedModel(reply("a\0b\ud800c")));
  await chat(workspace.ada, workspace.project.id);
  expect((await recordOf(workspace)).messages[1]?.content).toBe("ab\ufffdc");
});

it("without an API key, chat is unavailable but the rest works", async () => {
  const app = await startApp();
  const ada = await createActor(app);
  const { id } = (await ada.send("POST", "/api/projects", { name: "x" })).json<{ id: string }>();
  const response = await ada.send("POST", chatUrl(id), { message: "Hi" });
  expect(response.statusCode).toBe(503);
  expect(errorCode(response)).toBe("SERVICE_UNAVAILABLE");
});

it("checks email verification before model availability", async () => {
  const app = await buildApp(testConfig, { mailer: { send: () => Promise.resolve(), close: () => undefined } });
  onTestFinished(() => app.close());
  await app.ready();
  const ada = await createActor(app);
  const project = await createProject(ada);
  const response = await ada.send("POST", chatUrl(project.id), { message: "Hi" });
  expect(response.statusCode).toBe(403);
  expect(errorCode(response)).toBe("EMAIL_NOT_VERIFIED");
});
