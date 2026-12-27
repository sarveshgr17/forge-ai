import { expect, it } from "vitest";
import { chat, recordOf, startWorkspace } from "./helpers.ts";
import { callTools, finish, reasoning, reply, scriptedModel, text, toolCall } from "./model.ts";

it("charges the sum of all steps, with thinking counted once", async () => {
  const list = toolCall("list_files", {});
  const workspace = await startWorkspace(
    scriptedModel(
      callTools([list], { input: 1000, output: 100, thinking: 60 }),
      callTools([list], { input: 2000, output: 10 }),
      reply("Done.", { input: 3000, output: 5, thinking: 1 }),
    ),
  );
  await chat(workspace.ada, workspace.project.id);
  expect((await recordOf(workspace)).usage).toMatchObject([
    {
      model: "scripted",
      promptTokens: 6000,
      completionTokens: 54,
      thinkingTokens: 61,
      chargedTokens: 6115,
      isEstimated: false,
      outcome: "COMPLETED",
    },
  ]);
});

it("charges reported thinking, not the length of its summary", async () => {
  const workspace = await startWorkspace(
    scriptedModel(() => [
      ...reasoning("x".repeat(3000)),
      ...text("Done."),
      finish("stop", { input: 1000, output: 50, thinking: 40 }),
    ]),
  );
  await chat(workspace.ada, workspace.project.id);
  expect((await recordOf(workspace)).usage).toMatchObject([
    { promptTokens: 1000, completionTokens: 10, thinkingTokens: 40, chargedTokens: 1050, isEstimated: false },
  ]);
});

it.each([undefined, 0])("estimates a step whose usage the provider did not report (thinking: %s)", async (thinking) => {
  const silent = finish();
  if (silent.type !== "finish") throw new Error("Not a finish part");
  silent.usage.inputTokens.total = undefined;
  silent.usage.outputTokens.total = undefined;
  silent.usage.outputTokens.reasoning = thinking;
  const workspace = await startWorkspace(
    scriptedModel(() => [
      ...reasoning("x".repeat(150)),
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: "x".repeat(300) },
      { type: "text-end", id: "t" },
      silent,
    ]),
  );
  await chat(workspace.ada, workspace.project.id);
  const { usage: [usage] } = await recordOf(workspace);
  expect(usage).toMatchObject({ isEstimated: true, completionTokens: 100, thinkingTokens: 50 });
  expect(usage?.promptTokens).toBeGreaterThan(0);
});
