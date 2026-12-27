import { chatMessageSchema } from "@forge/shared";
import { expect, it } from "vitest";
import { createActor, errorCode, setRole } from "../helpers.ts";
import { chat, openChat, settled, startWorkspace } from "./helpers.ts";
import { callTools, never, reply, scriptedModel, write } from "./model.ts";

async function start() {
  const workspace = await startWorkspace(
    scriptedModel(callTools([write("src/a.ts", "export {};\n")]), reply("First."), reply("Second.")),
  );
  const { ada, project } = workspace;
  const url = `/api/projects/${project.id}/messages`;
  const list = async (query = "", actor = ada) => {
    const response = await actor.send("GET", url + query);
    expect(response.statusCode, response.body).toBe(200);
    return chatMessageSchema.array().parse(response.json());
  };
  return { ...workspace, url, list };
}

it("a new project has no messages", async () => {
  const { list } = await start();
  expect(await list()).toEqual([]);
});

it("returns the saved conversation, newest first, to any member", async () => {
  const { app, ada, project, list } = await start();
  const events = await chat(ada, project.id, "Make a file");
  const last = events.at(-1);
  if (last?.event !== "snapshot") throw new Error("No snapshot");
  await chat(ada, project.id, "Thanks");

  const messages = await list();
  expect(messages).toMatchObject([
    { seq: 4, role: "ASSISTANT", content: "Second.", authorId: null, snapshotId: null },
    { seq: 3, role: "USER", content: "Thanks", authorId: ada.userId },
    { seq: 2, role: "ASSISTANT", content: "First.", snapshotId: last.data.snapshotId },
    { seq: 1, role: "USER", content: "Make a file", authorId: ada.userId, status: "COMPLETED" },
  ]);
  expect(messages[0]?.turnId).toBe(messages[1]?.turnId);

  const viewer = await createActor(app);
  await setRole(app, project.id, viewer, "VIEWER");
  expect(await list("", viewer)).toEqual(messages);
});

it("says what the AI did in a turn, and which version came of it", async () => {
  const { app, ada, project, list } = await start();
  await chat(ada, project.id, "Make a file");
  // As a row that a later or an earlier version has written.
  await chat(ada, project.id, "Thanks");
  const known = { name: "read_files", paths: ["a.ts"], status: "completed" };
  await app.prisma.chatMessage.updateMany({
    where: { projectId: project.id, seq: 4 },
    data: { toolCalls: [{ name: "run_shell", paths: [], status: "completed" }, known] },
  });

  const viewer = await createActor(app);
  await setRole(app, project.id, viewer, "VIEWER");
  const [later, question, answer] = await list("", viewer);
  expect(answer).toMatchObject({
    toolCalls: [{ name: "write_file", paths: ["src/a.ts"], status: "completed", step: 1 }],
    snapshotVersion: 2,
  });
  expect(later).toMatchObject({ toolCalls: [known], snapshotVersion: null });
  expect(question).not.toHaveProperty("toolCalls");
});

it("a turn that was stopped has tool calls, but no version", async () => {
  const workspace = await startWorkspace(
    scriptedModel(callTools([write("half.ts", "x")]), async function* () { yield* []; await never(); }),
  );
  const stream = await openChat(workspace);
  await stream.until(({ event, data }) => event === "tool" && data.status === "completed");
  stream.drop();
  await settled(workspace);
  const response = await workspace.ada.send("GET", `/api/projects/${workspace.project.id}/messages`);
  expect(chatMessageSchema.array().parse(response.json())[0]).toMatchObject({
    status: "ABORTED",
    toolCalls: [{ name: "write_file", paths: ["half.ts"] }],
    snapshotVersion: null,
  });
});

it("pages back with `before`", async () => {
  const { ada, project, list } = await start();
  await chat(ada, project.id, "One");
  await chat(ada, project.id, "Two");
  expect((await list("?limit=3")).map(({ seq }) => seq)).toEqual([4, 3, 2]);
  expect((await list("?limit=3&before=2")).map(({ seq }) => seq)).toEqual([1]);
  expect(await list("?before=1")).toEqual([]);
});

it("refuses a malformed page", async () => {
  const { ada, url } = await start();
  for (const query of ["?limit=0", "?limit=101", "?before=0", "?before=x"]) {
    const response = await ada.send("GET", url + query);
    expect(response.statusCode).toBe(400);
    expect(errorCode(response)).toBe("VALIDATION_FAILED");
  }
});
