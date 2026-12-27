import { expect, it } from "vitest";
import { chat, recordOf, startWorkspace } from "./helpers.ts";
import { callTools, finish, reasoning, reply, scriptedModel, text, toolCall } from "./model.ts";

const list = () => toolCall("list_files", {});

it("asks Google for summaries of what the model thinks", async () => {
  const model = scriptedModel(reply());
  const { ada, project } = await startWorkspace(model);
  await chat(ada, project.id);
  expect(model.doStreamCalls[0]?.providerOptions).toEqual({
    google: { thinkingConfig: { includeThoughts: true } },
  });
});

it("streams them in order, with the step they belong to", async () => {
  const model = scriptedModel(
    callTools([...reasoning("Look ", "first."), ...reasoning("Then write."), list()]),
    () => [...reasoning("Now\0 sum up."), ...text("Done."), finish()],
  );
  const { ada, project } = await startWorkspace(model);
  const events = await chat(ada, project.id);
  expect(events.filter(({ event }) => event !== "tool")).toEqual([
    { event: "reasoning", data: { delta: "Look ", step: 1 } },
    { event: "reasoning", data: { delta: "first.", step: 1 } },
    { event: "reasoning", data: { delta: "\n\nThen write.", step: 1 } },
    { event: "reasoning", data: { delta: "Now sum up.", step: 2 } },
    { event: "message", data: { delta: "Done." } },
    { event: "usage", data: { tokens: 240 } },
  ]);
});

it.each([
  ["there is none", []],
  ["it has no text", reasoning()],
  ["it is empty", reasoning("", "")],
  ["it is blank", [...reasoning(" ", "\n\n"), ...reasoning("\n")]],
])("sends nothing if %s", async (_label, parts) => {
  const { ada, project } = await startWorkspace(scriptedModel(() => [...parts, ...text("Hi"), finish()]));
  expect(await chat(ada, project.id)).toEqual([
    { event: "message", data: { delta: "Hi" } },
    { event: "usage", data: { tokens: 120 } },
  ]);
});

it("is never saved, nor sent to the model in later turns", async () => {
  const secret = "my-private-thought";
  const model = scriptedModel(
    callTools([...reasoning(secret), list()]),
    () => [...reasoning(secret), ...text("Done."), finish()],
    reply(),
  );
  const workspace = await startWorkspace(model);
  const { ada, project } = workspace;
  expect(JSON.stringify(await chat(ada, project.id))).toContain(secret);
  await chat(ada, project.id, "And now?");
  const { messages } = await recordOf(workspace);
  expect(messages).toHaveLength(4);
  expect(JSON.stringify(messages)).not.toContain(secret);
  expect(JSON.stringify(model.doStreamCalls[2]?.prompt)).not.toContain(secret);
});
