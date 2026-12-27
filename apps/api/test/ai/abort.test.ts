import { describe, expect, it, vi } from "vitest";
import { errorCode, headOf, uniqueContent } from "../helpers.ts";
import { chat, openChat, recordOf, settled, startWorkspace } from "./helpers.ts";
import { callTools, finish, never, type Part, reasoning, reply, scriptedModel, type Step, text, toolCall, write } from "./model.ts";

/** Sends its parts, and then nothing more. */
const hangAfter =
  (parts: Part[]): Step =>
  async function* () {
    yield* parts;
    await never();
  };

describe("when the client disconnects", () => {
  it("while text is streaming: saves the messages, charges the tokens, frees the project", async () => {
    const model = scriptedModel(
      callTools([write("half.ts", uniqueContent())], { input: 1000, output: 50, thinking: 20 }),
      hangAfter([{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Now the" }]),
      reply("Fine."),
    );
    const workspace = await startWorkspace(model);
    const stream = await openChat(workspace, "Build it");
    await stream.until(({ event }) => event === "message");
    stream.drop();

    const { messages, usage: [usage], snapshots } = await settled(workspace);
    expect(snapshots).toHaveLength(1);
    expect(messages).toMatchObject([
      { role: "USER", status: "ABORTED", content: "Build it" },
      { role: "ASSISTANT", status: "ABORTED", content: "Now the", snapshotId: null },
    ]);
    // The finished step at its actual usage, and the interrupted one at an estimate.
    expect(usage).toMatchObject({ outcome: "ABORTED", isEstimated: true, thinkingTokens: 20 });
    expect(usage?.promptTokens).toBeGreaterThan(2000);
    expect(usage?.completionTokens).toBeGreaterThan(30);
    expect(usage?.chargedTokens).toBeLessThan(usage?.reservedTokens ?? 0);

    const { app: { redis }, ada, project } = workspace;
    await vi.waitFor(async () => {
      expect(await redis.exists(`forge:generation:${project.id}`)).toBe(0);
    }, 5000);
    expect((await chat(ada, project.id)).at(0)?.event).toBe("message");
    expect((await headOf(ada, project.id)).id).toBe(project.headSnapshotId);
  });

  it("while it thinks: counts the summary as thinking, and saves none of it", async () => {
    const model = scriptedModel(
      callTools([write("half.ts", uniqueContent())], { input: 1000, output: 50, thinking: 20 }),
      hangAfter(reasoning("x".repeat(300))),
    );
    const workspace = await startWorkspace(model);
    const stream = await openChat(workspace);
    await stream.until(({ event }) => event === "reasoning");
    stream.drop();

    const { messages, usage, snapshots } = await settled(workspace);
    expect(snapshots).toHaveLength(1);
    expect(messages).toMatchObject([{ status: "ABORTED" }, { status: "ABORTED", content: "", snapshotId: null }]);
    expect(usage).toMatchObject([
      { outcome: "ABORTED", isEstimated: true, completionTokens: 30, thinkingTokens: 120 },
    ]);
  });

  it("during a tool call", async () => {
    const workspace = await startWorkspace(
      scriptedModel(callTools([write("a.ts", "x"), toolCall("read_files", { paths: ["index.html"] })])),
    );
    const { blobs } = workspace.app;
    const reading = vi.spyOn(blobs, "get").mockImplementation(never);
    const stream = await openChat(workspace);
    await vi.waitFor(() => { expect(reading).toHaveBeenCalled(); }, 5000);
    stream.drop();

    const { messages, usage: [usage], snapshots } = await settled(workspace);
    expect(snapshots).toHaveLength(1);
    expect(messages.map(({ status }) => status)).toEqual(["ABORTED", "ABORTED"]);
    expect(usage).toMatchObject({ outcome: "ABORTED", isEstimated: true });
    expect(usage?.chargedTokens).toBeGreaterThan(0);
  });

  it("before the model has answered: still charges for the prompt", async () => {
    const model = scriptedModel(hangAfter([]));
    const workspace = await startWorkspace(model);
    const stream = openChat(workspace);
    await vi.waitFor(() => { expect(model.doStreamCalls).toHaveLength(1); }, 5000);
    (await stream).drop();
    const { usage: [usage] } = await settled(workspace);
    expect(usage).toMatchObject({ outcome: "ABORTED", completionTokens: 0 });
    expect(usage?.promptTokens).toBeGreaterThan(0);
  });
});

it("closing the API ends open turns, and settles them first", async () => {
  const workspace = await startWorkspace(scriptedModel(hangAfter(text("Hm"))));
  const stream = await openChat(workspace);
  await stream.until(({ event }) => event === "message");
  await workspace.app.close();
  await stream.ended;
  expect(stream.events().at(-1)).toMatchObject({ event: "error", data: { code: "SERVICE_UNAVAILABLE" } });

  const other = await startWorkspace(scriptedModel(reply()));
  const { messages, usage } = await recordOf({ ...other, project: workspace.project });
  expect(messages.map(({ status }) => status)).toEqual(["FAILED", "FAILED"]);
  expect(usage).toMatchObject([{ outcome: "FAILED" }]);
});

it("a turn that ends normally is not an abort", async () => {
  const workspace = await startWorkspace(scriptedModel(() => [...text("Hi"), finish()]));
  const stream = await openChat(workspace);
  await stream.ended;
  expect((await recordOf(workspace)).usage).toMatchObject([{ outcome: "COMPLETED", isEstimated: false }]);
  const next = await workspace.ada.send("POST", `/api/projects/${workspace.project.id}/chat/stream`, {
    message: "",
  });
  expect(errorCode(next)).toBe("VALIDATION_FAILED");
});
