import type { ChatEvent, ChatMessage } from "@forge/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { activityLine, button, openProject, section } from "./render.tsx";
import { eventStream, FakeServer } from "./server.ts";

const calls: ChatMessage["toolCalls"] = [
  { name: "read_files", paths: ["src/App.tsx"], status: "completed", step: 1 },
  { name: "edit_file", paths: ["src/App.tsx"], status: "completed", step: 2 },
  { name: "write_file", paths: ["src/Cart.tsx"], status: "completed", step: 2 },
];

/** A saved turn that changed one file and added another, and maybe a version after it. */
async function saved(extra: Partial<ChatMessage> = {}, later?: Record<string, string>) {
  const server = new FakeServer();
  const project = server.addProject();
  const { id: snapshotId, version } = project.commit("AI", { ...project.head.files, "src/App.tsx": "new app", "src/Cart.tsx": "cart" });
  project.addTurn("Add a cart", "Added.", { snapshotId, snapshotVersion: version, toolCalls: calls, ...extra });
  if (later) project.commit("MANUAL", later);
  const { user } = await openProject(server, project);
  await screen.findByText("Added.");
  return { user };
}

it("is one line at first, and opens and closes", async () => {
  const { user } = await saved();
  const line = await activityLine();
  expect(line.textContent).toBe("Activity: Explored 1 file · Updated 2 files · Snapshot v2");
  expect(line.getAttribute("aria-expanded")).toBe("false");
  expect(section("Edited")).toEqual([]);
  await user.click(line);
  expect(line.getAttribute("aria-expanded")).toBe("true");
  expect(section("Inspected")).toEqual(["Read src/App.tsx"]);
  expect(section("Edited")).toEqual(["Updated src/App.tsx Changes", "Updated src/Cart.tsx Changes"]);
  expect(section("Outcome")).toEqual(["Committed snapshot v2"]);
  await user.click(line);
  expect(line.getAttribute("aria-expanded")).toBe("false");
  expect(section("Edited")).toEqual([]);
});

it("leaves out sections that would be empty, and has no thought after a reload", async () => {
  const { user } = await saved({ toolCalls: calls.slice(0, 1), snapshotId: null, snapshotVersion: null });
  await user.click(await activityLine());
  expect(screen.queryByText("Plan")).toBeNull();
  expect(screen.queryByText("Edited")).toBeNull();
  expect(screen.queryByRole("button", { name: "Thought" })).toBeNull();
  expect(section("Outcome")).toEqual(["No files were changed."]);
});

it("opens a file in the editor, but offers that only if it still exists", async () => {
  const { user } = await saved({}, { "src/App.tsx": "newer", "src/main.tsx": "main" });
  await user.click(await activityLine());
  expect(screen.queryByRole("button", { name: "Open src/Cart.tsx" })).toBeNull();
  const edited = screen.getByRole("list", { name: "Edited" });
  await user.click(within(edited).getByRole("button", { name: "Open src/App.tsx" }));
  expect(await screen.findByRole("textbox", { name: "Code of src/App.tsx" })).toHaveProperty("value", "newer");
});

it("shows what the turn changed in a file, also when there are newer versions", async () => {
  const { user } = await saved({}, { "src/App.tsx": "newer" });
  await user.click(await activityLine());
  await user.click(button("Changes to src/App.tsx"));
  const dialog = await screen.findByRole("dialog", { name: "Version 2" });
  await within(dialog).findByText("+new app");
  expect(within(dialog).getByText("-// Shop")).toBeDefined();
  expect(within(dialog).queryByText("+cart")).toBeNull(); // the other file is closed
});

it("offers no changes for a turn that was not saved", async () => {
  const { user } = await saved({ status: "ABORTED", snapshotId: null, snapshotVersion: null });
  await user.click(await activityLine());
  expect(section("Edited")).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /^Changes to/ })).toBeNull();
  expect(section("Outcome")).toEqual(["Stopped. File changes from this turn were discarded."]);
});

it("follows the thoughts while the turn runs, and then folds them", async () => {
  const server = new FakeServer();
  const project = server.addProject();
  const stream = eventStream<ChatEvent>();
  server.on.set("POST /chat/stream", () => stream.response);
  const { user } = await openProject(server, project);
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Go{Enter}");
  const think = (delta: string, step: number) => {
    act(() => { stream.push({ event: "reasoning", data: { delta, step } }); });
  };
  think("**Planning a toggle**\n\nDetails.", 1);
  await screen.findByText("Planning a toggle");
  think("**Checking the layout**", 2);
  await screen.findByText("Checking the layout");
  expect(screen.queryByText("Planning a toggle")).toBeNull();
  act(() => { stream.end(); });

  const thought = await screen.findByRole("button", { name: "Thought" });
  expect(thought.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Checking the layout")).toBeNull();
  await user.click(thought);
  await waitFor(() => { expect(thought.getAttribute("aria-expanded")).toBe("true"); });
  expect(screen.getByText("Planning a toggle").hidden).toBe(false); // what the turn set out to do
});
