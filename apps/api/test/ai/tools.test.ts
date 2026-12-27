import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { headOf, uniqueContent } from "../helpers.ts";
import { chat, readContent, recordOf, startWorkspace } from "./helpers.ts";
import { callTools, type ModelCall, type Part, reply, scriptedModel, toolCall, write } from "./model.ts";

/** What the tools of earlier steps returned, as the model sees it. */
const results = (call: ModelCall | undefined) =>
  call?.prompt.flatMap((message) =>
    message.role === "tool"
      ? message.content.flatMap((part) => (part.type === "tool-result" ? [part.output] : []))
      : [],
  ) ?? [];

/** Runs one step of tool calls, and returns the results the model gets. */
async function run(...calls: Part[]) {
  const model = scriptedModel(callTools(calls), reply());
  const workspace = await startWorkspace(model);
  const events = await chat(workspace.ada, workspace.project.id);
  expect(model.doStreamCalls).toHaveLength(2);
  return { workspace, events, results: results(model.doStreamCalls[1]) };
}

describe("reads", () => {
  it("see the writes and deletes of the same turn, in the order they were made", async () => {
    const { results: [, , read, list] } = await run(
      write("src/new.ts", "staged"),
      toolCall("delete_file", { path: "src/App.tsx" }),
      toolCall("read_files", { paths: ["src/new.ts", "src/App.tsx", "index.html"] }),
      toolCall("list_files", {}),
    );
    expect(read).toMatchObject({
      type: "json",
      value: {
        files: [
          { path: "src/new.ts", content: "staged" },
          { path: "src/App.tsx", error: "File not found" },
          { path: "index.html", content: expect.stringContaining("<html") as string },
        ],
      },
    });
    const listed = JSON.stringify(list);
    expect(listed).toContain("src/new.ts");
    expect(listed).not.toContain("src/App.tsx");
  });

  it("leave out files that are too large, but say so", async () => {
    const { results: [, read] } = await run(
      write("big.txt", "x".repeat(300 * 1024)),
      toolCall("read_files", { paths: ["big.txt", "index.html"] }),
    );
    expect(read).toMatchObject({
      value: {
        files: [
          { path: "big.txt", error: expect.stringContaining("too large") as string },
          { path: "index.html", content: expect.any(String) as string },
        ],
      },
    });
  });

  it("accept 20 paths and refuse 21", async () => {
    const paths = Array.from({ length: 21 }, (_, i) => `f${String(i)}.ts`);
    const { results: [ok, tooMany], events } = await run(
      toolCall("read_files", { paths: paths.slice(1) }),
      toolCall("read_files", { paths }),
    );
    expect(ok?.type).toBe("json");
    expect(tooMany?.type).toMatch(/^error/);
    expect(events).toContainEqual(
      expect.objectContaining({ data: expect.objectContaining({ status: "failed" }) as object }),
    );
  });
});

describe("a bad call", () => {
  it.each([
    ["path traversal", write("../evil.ts", "x")],
    ["encoded path traversal", write("%2e%2e/evil.ts", "x")],
    ["an absolute path", toolCall("read_files", { paths: ["/etc/passwd"] })],
    ["a missing argument", toolCall("write_file", { path: "a.ts" })],
    ["a tool that does not exist", toolCall("run_shell", { command: "ls" })],
    ["deleting a file that does not exist", toolCall("delete_file", { path: "nope.ts" })],
    ["a file where a folder is", write("src", "x")],
    ["a folder where a file is", write("index.html/a.ts", "x")],
  ])("%s goes back to the model as an error, and the turn goes on", async (_label, call) => {
    const good = uniqueContent();
    const { workspace, events, results: [error] } = await run(call, write("good.ts", good));
    expect(error?.type).toMatch(/^error/);
    expect(JSON.stringify(error)).not.toMatch(/"value":(\{\}|"")/);
    expect(events.at(-1)?.event).toBe("snapshot");
    expect(await readContent(workspace, "good.ts")).toBe(good);
    const { files } = await headOf(workspace.ada, workspace.project.id);
    expect(files.filter(({ path }) => path.includes("evil"))).toEqual([]);
  });
});

it("text that looks like a file tag is only text", async () => {
  const path = `${randomUUID()}.ts`;
  const workspace = await startWorkspace(
    scriptedModel(reply(`<file path="${path}">export {}</file>`)),
  );
  const events = await chat(workspace.ada, workspace.project.id);
  expect(events.map(({ event }) => event)).toEqual(["message", "usage"]);
  expect((await recordOf(workspace)).snapshots).toHaveLength(1);
});
