import { describe, expect, it } from "vitest";
import { applyEdits } from "../../src/modules/ai/tools.ts";
import { chat, readContent, recordOf, startWorkspace } from "./helpers.ts";
import { callTools, reply, scriptedModel, toolCall, write } from "./model.ts";

const edit = (path: string, ...edits: [oldText: string, newText: string][]) =>
  toolCall("edit_file", { path, edits: edits.map(([oldText, newText]) => ({ oldText, newText })) });

describe("applyEdits", () => {
  it("applies edits in order, and takes the new text literally", () => {
    const edits = [{ oldText: "b", newText: "$& $1 b2" }, { oldText: "b2 c", newText: "" }];
    expect(applyEdits("a b c", edits)).toBe("a $& $1 ");
  });

  it.each([
    ["x", "was not found"],
    ["a", "more than once"],
    ["aa", "more than once"], // they overlap
  ])("refuses %j", (oldText, problem) => {
    expect(() => applyEdits("aaa", [{ oldText, newText: "" }])).toThrow(problem);
  });
});

it("changes parts of a file, shows all of it, and saves it with the turn", async () => {
  const model = scriptedModel(
    callTools([write("a.ts", "one\ntwo\nthree\n"), edit("a.ts", ["two", "2"], ["three", "3"]), edit("a.ts", ["one", "1"])]),
    reply(),
  );
  const workspace = await startWorkspace(model);
  const events = await chat(workspace.ada, workspace.project.id);
  const written = events.flatMap(({ event, data }) => (event === "file" && data.action === "write" ? [data.content] : []));
  expect(written).toEqual(["one\ntwo\nthree\n", "one\n2\n3\n", "1\n2\n3\n"]);
  expect(await readContent(workspace, "a.ts")).toBe("1\n2\n3\n");
  const { messages } = await recordOf(workspace);
  expect(JSON.stringify(messages.at(-1)?.toolCalls)).toContain("edit_file");
});

it("changes nothing if one edit does not fit, and tells the model why", async () => {
  const model = scriptedModel(
    callTools([write("a.ts", "one two"), edit("a.ts", ["one", "1"], ["nope", "x"]), edit("missing.ts", ["a", "b"])]),
    reply(),
  );
  const workspace = await startWorkspace(model);
  const events = await chat(workspace.ada, workspace.project.id);
  expect(events.filter(({ event, data }) => event === "tool" && "status" in data && data.status === "failed")).toHaveLength(2);
  expect(JSON.stringify(model.doStreamCalls[1]?.prompt)).toContain("oldText of edit 2 was not found");
  expect(await readContent(workspace, "a.ts")).toBe("one two");
});

it("refuses a file that is too large while the model can still correct it", async () => {
  const workspace = await startWorkspace(
    scriptedModel(callTools([write("big.ts", "x".repeat(1024 * 1024 + 1)), write("ok.ts", "fine")]), reply()),
  );
  const events = await chat(workspace.ada, workspace.project.id);
  expect(events.at(-1)?.event).toBe("snapshot");
  expect(await readContent(workspace, "ok.ts")).toBe("fine");
});

it("gives an app a database, and tells the model how to use it", async () => {
  const model = scriptedModel(
    callTools([toolCall("enable_backend", { collections: { todos: { access: "private" } } })]),
    reply(),
  );
  const workspace = await startWorkspace(model);
  const events = await chat(workspace.ada, workspace.project.id);
  const written = events.flatMap(({ event, data }) => (event === "file" ? [data.path] : []));
  expect(written).toEqual(["forge.data.json", "src/lib/forge.ts"]);
  expect(JSON.parse((await readContent(workspace, "forge.data.json")) ?? "")).toEqual({ collections: { todos: { access: "private" } } });
  expect(await readContent(workspace, "src/lib/forge.ts")).toContain("export function collection");
  expect(JSON.stringify(model.doStreamCalls[1]?.prompt)).toContain("auth.signUp");
});
