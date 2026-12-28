import { setTimeout as sleep } from "node:timers/promises";
import type { AddressInfo } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import { createFakeGemini } from "../../../../scripts/fake-gemini.ts";
import { createChatModel } from "../../src/modules/ai/model.ts";
import { testConfig, uniqueContent } from "../helpers.ts";
import { chat, readContent, recordOf, startWorkspace } from "./helpers.ts";
import { callTools, finish, never, type Part, reply, scriptedModel, type Step, text, write } from "./model.ts";

/** Well above the pauses of a busy machine, which would look like silence. */
const SILENCE_MS = 600;
const config = { ...testConfig, aiSilenceMs: SILENCE_MS };

/** Sends its parts, and then nothing more. */
const stallAfter =
  (...parts: Part[]): Step =>
  async function* () {
    yield* parts;
    await never();
  };

const cutText: Part[] = [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Now the" }];

it("repeats a step that went silent, and keeps the finished ones", async () => {
  const [first, half, second] = [uniqueContent(), uniqueContent(), uniqueContent()];
  const model = scriptedModel(
    callTools([...text("First."), write("a.ts", first)]),
    stallAfter(...cutText, write("a.ts", half), write("half.ts", half)),
    callTools([write("b.ts", second)]),
    reply("All done."),
  );
  const workspace = await startWorkspace(model, config);
  const events = await chat(workspace.ada, workspace.project.id);
  expect(events.at(-1)?.event).toBe("snapshot");
  // The client forgets what the step had sent: its text, tools and files.
  expect(events.filter(({ event }) => event === "retry")).toEqual([
    { event: "retry", data: { step: 2, replyLength: "First.".length } },
  ]);

  // The model is asked the same again, with everything that it had finished.
  const prompts = model.doStreamCalls.map(({ prompt }) => prompt);
  expect(prompts).toHaveLength(4);
  expect(prompts[2]).toEqual(prompts[1]);
  expect(prompts[2]?.length).toBeGreaterThan(prompts[0]?.length ?? 0);

  expect(await readContent(workspace, "a.ts")).toBe(first);
  expect(await readContent(workspace, "b.ts")).toBe(second);
  expect(await readContent(workspace, "half.ts")).toBeUndefined();
  const { messages, usage, snapshots } = await recordOf(workspace);
  expect(snapshots).toHaveLength(2);
  expect(messages[1]).toMatchObject({
    status: "COMPLETED",
    content: "First.\n\nAll done.",
    toolCalls: [{ paths: ["a.ts"], step: 1 }, { paths: ["b.ts"], step: 2 }],
  });
  // Three finished steps, and the one that we ended, which the provider bills too.
  expect(usage).toMatchObject([{ outcome: "COMPLETED", isEstimated: true }]);
  expect(usage[0]?.promptTokens).toBeGreaterThan(300);
  expect(usage[0]?.completionTokens).toBeGreaterThan(60);
});

it("keeps the finished steps when the next one never says anything", async () => {
  const content = uniqueContent();
  const model = scriptedModel(callTools([...text("First."), write("a.ts", content)]), stallAfter(), reply("Done."));
  const workspace = await startWorkspace(model, config);
  const events = await chat(workspace.ada, workspace.project.id);
  expect(events).toContainEqual({ event: "retry", data: { step: 2, replyLength: 6 } });
  expect(events.at(-1)?.event).toBe("snapshot");
  expect(await readContent(workspace, "a.ts")).toBe(content);
  const { messages } = await recordOf(workspace);
  expect(messages[1]).toMatchObject({ content: "First.\n\nDone.", toolCalls: [{ paths: ["a.ts"], step: 1 }] });
});

it("gives up after three silent tries, charges them, and says so", async () => {
  const model = scriptedModel(stallAfter());
  const workspace = await startWorkspace(model, config);
  const startedAt = performance.now();
  const events = await chat(workspace.ada, workspace.project.id);
  expect(events.at(-1)).toMatchObject({
    event: "error",
    data: { code: "AI_PROVIDER_FAILED", message: expect.stringContaining("stopped answering") as string },
  });
  expect(model.doStreamCalls).toHaveLength(3);
  // Each try has more time, in case the model is only slow.
  expect(performance.now() - startedAt).toBeGreaterThan(SILENCE_MS * 6 * 0.9);
  const { usage: [usage], messages } = await recordOf(workspace);
  expect(messages).toMatchObject([{ status: "FAILED" }, { status: "FAILED", content: "" }]);
  expect(usage).toMatchObject({ outcome: "FAILED", isEstimated: true, completionTokens: 0 });
  expect((usage?.promptTokens ?? 0) % 3).toBe(0);
  expect(usage?.promptTokens).toBeGreaterThan(1500);
});

it("leaves a model alone that is slow but not silent", async () => {
  const model = scriptedModel(async function* () {
    yield { type: "text-start", id: "t" };
    for (let i = 0; i < 8; i++) {
      await sleep(SILENCE_MS / 6);
      yield { type: "text-delta", id: "t", delta: "." };
    }
    yield { type: "text-end", id: "t" };
    yield finish();
  });
  const workspace = await startWorkspace(model, config);
  const events = await chat(workspace.ada, workspace.project.id);
  expect(events.filter(({ event }) => event === "retry")).toEqual([]);
  expect(events.at(-1)?.event).toBe("usage");
  expect(model.doStreamCalls).toHaveLength(1);
});

it("notices a silent connection of the real provider's client", async () => {
  const gemini = createFakeGemini().listen(0, "127.0.0.1");
  onTestFinished(() => {
    gemini.closeAllConnections();
    gemini.close();
  });
  await new Promise((resolve) => gemini.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${String((gemini.address() as AddressInfo).port)}`;
  const model = createChatModel({ apiKey: "x", model: "gemini", baseUrl });
  if (!model) throw new Error("No model");
  const workspace = await startWorkspace(model, config);
  const events = await chat(workspace.ada, workspace.project.id, "[hang]");
  expect(events.filter(({ event }) => event === "retry")).toHaveLength(2);
  expect(events.at(-1)).toMatchObject({ event: "error", data: { code: "AI_PROVIDER_FAILED" } });
});
