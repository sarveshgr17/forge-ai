import { describe, expect, it } from "vitest";
import { activityOf, headlineOf, summaryOf } from "../src/features/workspace/activity.ts";
import type { Outcome, StagedFiles, ToolCall, TurnStep } from "../src/features/workspace/useGeneration.ts";

let id = 0;
const call = (name: ToolCall["name"], status: ToolCall["status"], paths?: string[]): ToolCall =>
  ({ id: String(++id), name, status, paths });
const step = (number: number, toolCalls: ToolCall[], more: Partial<TurnStep> = {}): TurnStep =>
  ({ step: number, thinking: "", toolCalls, ...more });
const of = (calls: ToolCall[], { staged = {}, isRunning = false }: { staged?: StagedFiles; isRunning?: boolean } = {}) =>
  activityOf(calls.map((one, index) => step(index + 1, [one])), staged, isRunning);
const rows = (list: { path?: string | undefined; label: string }[]) =>
  list.map(({ path, label }) => (path === undefined ? label : `${label} ${path}`));

describe("files", () => {
  it("lists a file once, however often it was read or changed", () => {
    const { inspected, edited } = of([
      call("read_files", "completed", ["a.ts", "b.ts"]),
      call("read_files", "completed", ["b.ts", "c.ts"]),
      call("write_file", "completed", ["a.ts"]),
      call("edit_file", "completed", ["a.ts"]),
    ]);
    expect(rows(inspected)).toEqual(["Read a.ts", "Read b.ts", "Read c.ts"]);
    expect(rows(edited)).toEqual(["Updated a.ts"]);
  });

  it.each([
    ["a file that was deleted in the end", ["write_file", "delete_file"], "Deleted a.ts"],
    ["a file that was written again", ["delete_file", "write_file"], "Updated a.ts"],
  ] as const)("shows %s", (_label, names, row) => {
    expect(rows(of(names.map((name) => call(name, "completed", ["a.ts"]))).edited)).toEqual([row]);
  });

  it("forgets a failure that was made good, before or after it", () => {
    const [failed, done] = [call("edit_file", "failed", ["a.ts"]), call("edit_file", "completed", ["a.ts"])];
    expect(rows(of([failed, done]).edited)).toEqual(["Updated a.ts"]);
    expect(rows(of([done, failed]).edited)).toEqual(["Updated a.ts"]);
  });

  it("shows a failure that stands, but does not count it", () => {
    const activity = of([call("write_file", "failed", ["../x"]), call("read_files", "failed", ["y"])]);
    expect(rows(activity.edited)).toEqual(["Could not update ../x"]);
    expect(rows(activity.inspected)).toEqual(["Could not read y"]);
    expect(summaryOf(activity)).toBe("Activity");
  });

  it("shows what is under way, and that it was cut off once the turn is over", () => {
    const calls = [call("edit_file", "completed", ["a.ts"]), call("edit_file", "started", ["a.ts"]), call("write_file", "started", ["b.ts"])];
    const running = of(calls, { isRunning: true });
    expect(rows(running.edited)).toEqual(["Updating a.ts", "Updating b.ts"]);
    expect(running.current).toBe("Updating b.ts");
    const over = of(calls);
    expect(rows(over.edited)).toEqual(["Updated a.ts", "Did not finish updating b.ts"]);
    expect(over.current).toBeUndefined();
  });

  it("takes all files of a call, and staged ones whose call has not ended", () => {
    const staged = { "a.json": "{}", "b.ts": "b", "c.ts": null };
    const { edited } = of([call("enable_backend", "completed", ["a.json", "b.ts"])], { staged, isRunning: true });
    expect(rows(edited)).toEqual(["Updated a.json", "Updated b.ts", "Deleted c.ts"]);
  });

  it("names calls whose files are not known", () => {
    expect(of([call("write_file", "started")], { isRunning: true }).current).toBe("Writing a file");
    expect(rows(of([call("enable_backend", "failed", [])]).edited)).toEqual(["Could not set up the database"]);
    const repaired = of([call("enable_backend", "failed", []), call("enable_backend", "completed", ["a.json"])]);
    expect(rows(repaired.edited)).toEqual(["Updated a.json"]);
    expect(rows(of([call("read_files", "completed", [])]).inspected)).toEqual(["Found none of the requested files"]);
  });

  it("lists a look through the project once", () => {
    const activity = of([call("list_files", "completed", []), call("list_files", "completed", [])]);
    expect(rows(activity.inspected)).toEqual(["Looked through the project"]);
    expect(summaryOf(activity)).toBe("Looked through the project");
  });

  it("shortens the current action when it is about many files", () => {
    const calls = [call("read_files", "started", ["a.ts", "b.ts", "c.ts"])];
    expect(of(calls, { isRunning: true }).current).toBe("Reading a.ts and 2 more");
  });
});

describe("build checks", () => {
  it("keeps each attempt", () => {
    const steps = [step(1, [], { check: "failed" }), step(2, [], { check: "passed" })];
    expect(activityOf(steps, {}, false).checks).toEqual(["failed", "passed"]);
  });

  it("says what is going on", () => {
    const current = (check: TurnStep["check"]) => activityOf([step(1, [], { check })], {}, true).current;
    expect(current("started")).toBe("Building the app to check it…");
    expect(current("failed")).toBe("The app did not build. Fixing it…");
    expect(current("passed")).toBeUndefined();
    expect(activityOf([step(1, [], { check: "started" })], {}, false).checks).toEqual(["cut"]);
  });
});

describe("summary", () => {
  const read = call("read_files", "completed", ["a", "b", "c"]);
  const write = call("write_file", "completed", ["a"]);
  const remove = call("delete_file", "completed", ["b"]);
  it.each<[string, ToolCall[], Outcome | undefined, string | undefined]>([
    ["running", [read, write], undefined, "Explored 3 files · Updated 1 file"],
    ["committed", [read, write, remove], { type: "committed", version: 14 }, "Explored 3 files · Updated 2 files · Snapshot v14"],
    ["committed by an older server", [], { type: "committed" }, "Saved as a new version"],
    ["stopped", [read, write], { type: "stopped" }, "Explored 3 files · Updated 1 file · Discarded staged changes (aborted)"],
    ["failed", [write], { type: "failed" }, "Updated 1 file · Discarded staged changes (error)"],
    ["stopped without changes", [read], { type: "stopped" }, "Explored 3 files · Stopped"],
    ["failed without changes", [], { type: "failed" }, "Did not finish"],
    ["connection lost", [write], { type: "unknown" }, "Updated 1 file"],
    ["only read", [read], { type: "unchanged" }, "Explored 3 files"],
    ["changed back", [write], { type: "unchanged" }, "Updated 1 file · No files changed in the end"],
    ["only talked", [], { type: "unchanged" }, undefined],
    ["nothing yet", [], undefined, undefined],
  ])("%s", (_label, calls, outcome, expected) => {
    expect(summaryOf(of(calls), outcome)).toBe(expected);
  });
});

describe("headlines", () => {
  it.each([
    ["", undefined],
    ["  \n", undefined],
    ["**Planning the nav", undefined],
    ["**Planning the navbar**", "Planning the navbar"],
    ["**First**\n\nSome text.\n\n**Second**\n\nMore.", "Second"],
    ["## Checking `App.tsx`\n\nText.", "Checking App.tsx"],
    ["I will **check** the layout. Then I write.", "I will check the layout."],
    ["Look at src/App.tsx first. Then go on.", "Look at src/App.tsx first."],
    ["Still going", "Still going"],
  ])("%j", (thinking, expected) => {
    expect(headlineOf(thinking)).toBe(expected);
  });

  it("makes a plan of them, without repeats", () => {
    const steps = ["**One**", "", "**One**", "**Two**", "**One**"].map((thinking, index) => step(index + 1, [], { thinking }));
    const { plan, thought } = activityOf(steps, {}, true);
    expect(plan).toEqual(["One", "Two"]);
    expect(thought).toBe("One"); // the latest
  });
});
