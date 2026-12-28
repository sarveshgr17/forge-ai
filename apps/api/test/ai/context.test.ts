import { MAX_TURN_STEPS } from "@forge/shared";
import { describe, expect, it } from "vitest";
import { buildHistory, HISTORY_TOKENS, type PastTurn } from "../../src/modules/ai/context.ts";
import { chat, startWorkspace } from "./helpers.ts";
import { callTools, type ModelCall, reply, scriptedModel, write } from "./model.ts";

/** The conversation the model was sent, without the instructions. */
const conversation = (call: ModelCall | undefined) =>
  call?.prompt.flatMap((message) =>
    message.role === "user" || message.role === "assistant"
      ? message.content.map((part) => [message.role, part.type === "text" ? part.text : part.type])
      : [],
  );
const instructions = (call: ModelCall | undefined) =>
  call?.prompt.find((message) => message.role === "system")?.content;

describe("what the model is sent", () => {
  it("includes the earlier turns, oldest first", async () => {
    const model = scriptedModel(reply("Hello Ada."), reply("Blue."), reply("Ada, blue."));
    const { ada, project } = await startWorkspace(model);
    await chat(ada, project.id, "I am Ada");
    await chat(ada, project.id, "I like blue");
    await chat(ada, project.id, "Who am I?");
    expect(conversation(model.doStreamCalls[0])).toEqual([["user", "I am Ada"]]);
    expect(conversation(model.doStreamCalls[2])).toEqual([
      ["user", "I am Ada"],
      ["assistant", "Hello Ada."],
      ["user", "I like blue"],
      ["assistant", "Blue."],
      ["user", "Who am I?"],
    ]);
  });

  it("includes the current file tree, and the tools", async () => {
    const model = scriptedModel(callTools([write("src/fresh.ts", "x")]), reply(), reply());
    const { ada, project } = await startWorkspace(model);
    await chat(ada, project.id);
    expect(instructions(model.doStreamCalls[0])).toContain("src/App.tsx");
    expect(instructions(model.doStreamCalls[0])).not.toContain("src/fresh.ts");
    await chat(ada, project.id);
    expect(instructions(model.doStreamCalls[2])).toContain("src/fresh.ts");
    expect(model.doStreamCalls[0]?.tools?.map((tool) => tool.name).sort()).toEqual([
      "delete_file", "edit_file", "enable_backend", "list_files", "read_files", "write_file",
    ]);
    expect(model.doStreamCalls[0]?.maxOutputTokens).toBeGreaterThan(0);
  });

  it("says how many steps there are, so that the model plans for them", async () => {
    const model = scriptedModel(reply());
    const { ada, project } = await startWorkspace(model);
    await chat(ada, project.id);
    expect(instructions(model.doStreamCalls[0])).toContain(`${String(MAX_TURN_STEPS)} steps`);
  });

  it("tells the next turn that the last one ran out of steps", async () => {
    const steps = Array.from({ length: MAX_TURN_STEPS }, (_, i) => callTools([write(`src/${String(i)}.ts`, "x")]));
    const model = scriptedModel(...steps, reply("Finished."), reply());
    const { ada, project } = await startWorkspace(model);
    await chat(ada, project.id, "Build it");
    await chat(ada, project.id, "continue");
    expect(conversation(model.doStreamCalls[MAX_TURN_STEPS])?.[1]?.[1]).toMatch(/src\/9\.ts.*ran out of steps/s);
    await chat(ada, project.id, "Thanks");
    expect(conversation(model.doStreamCalls[MAX_TURN_STEPS + 1])?.[3]).toEqual(["assistant", "Finished."]);
  });

  it("never includes another project's conversation", async () => {
    const model = scriptedModel(reply());
    const { ada, project } = await startWorkspace(model);
    await chat(ada, project.id, "Secret");
    const other = (await ada.send("POST", "/api/projects", { name: "y" })).json<{ id: string }>();
    await chat(ada, other.id, "Hi");
    expect(conversation(model.doStreamCalls[1])).toEqual([["user", "Hi"]]);
  });
});

describe("buildHistory", () => {
  const turn = (user: string, details: Partial<PastTurn> = {}): PastTurn => ({
    user,
    assistant: `re: ${user}`,
    status: "COMPLETED",
    changedPaths: [],
    ranOut: false,
    ...details,
  });
  const texts = (turns: PastTurn[]) => buildHistory(turns).map(({ content }) => content);

  it("drops whole turns, oldest first, when over budget", () => {
    const third = "x".repeat(HISTORY_TOKENS); // a third of the budget, at 3 bytes a token
    const turns = ["a", "b", "c", "d"].map((name) => turn(name + third, { assistant: name }));
    const kept = buildHistory(turns);
    expect(kept.map(({ role, content }) => [role, typeof content === "string" && content[0]])).toEqual([
      ["user", "c"], ["assistant", "c"], ["user", "d"], ["assistant", "d"],
    ]);
  });

  it("does not skip over a large turn to reach an older one", () => {
    const huge = turn("x".repeat(HISTORY_TOKENS * 4));
    expect(texts([turn("old"), huge, turn("new")])).toEqual(["new", "re: new"]);
  });

  it.each(["ABORTED", "FAILED"] as const)("says that the changes of a turn that %s are gone", (status) => {
    const [, assistant] = texts([turn("Go", { status, assistant: "I will" })]);
    expect(assistant).toMatch(/^I will\n\n.*discarded/s);
  });

  it("never sends an empty message, which providers refuse", () => {
    const [, assistant] = texts([turn("Go", { assistant: "", changedPaths: ["a.ts"] })]);
    expect(assistant).toContain("a.ts");
    expect(texts([turn("Go", { assistant: "" })])[1]).not.toBe("");
  });
});
