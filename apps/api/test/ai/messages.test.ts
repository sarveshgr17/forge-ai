import { chatMessageSchema } from "@forge/shared";
import { expect, it } from "vitest";
import { createActor, errorCode, setRole } from "../helpers.ts";
import { chat, startWorkspace } from "./helpers.ts";
import { callTools, reply, scriptedModel, write } from "./model.ts";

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
