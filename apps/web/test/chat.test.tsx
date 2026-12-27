import { type ChatEvent, type ChatMessage, MAX_TURN_STEPS } from "@forge/shared";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { button, code, openProject } from "./render.tsx";
import { eventStream, FakeServer, failure } from "./server.ts";

async function start() {
  const server = new FakeServer();
  const project = server.addProject();
  const stream = eventStream<ChatEvent>();
  server.on.set("POST /chat/stream", ({ signal }) => {
    signal?.addEventListener("abort", () => { stream.fail(new DOMException("Aborted", "AbortError")); });
    return stream.response;
  });
  const { user } = await openProject(server, project);
  const input = () => screen.getByRole("textbox", { name: "Message" });
  const push = (event: ChatEvent) => { act(() => { stream.push(event); }); };
  const end = () => { act(() => { stream.end(); }); };
  const send = async (message = "Add a cart") => { await user.type(input(), `${message}{Enter}`); };
  return { server, project, user, input, push, end, send };
}

it("shows text, tools and files as they arrive, and then the saved turn", async () => {
  const { server, project, input, push, end, send } = await start();
  await send();
  await screen.findByText("Add a cart");
  expect(input()).toHaveProperty("value", "");
  expect(server.callsTo("/chat/stream")[0]?.body).toEqual({ message: "Add a cart" });

  push({ event: "message", data: { delta: "Adding " } });
  push({ event: "message", data: { delta: "it." } });
  await screen.findByText("Adding it.");
  push({ event: "tool", data: { toolCallId: "1", name: "write_file", status: "started" } });
  await screen.findByText("Writing a file");
  push({ event: "file", data: { action: "write", path: "src/Cart.tsx", content: "cart" } });
  push({ event: "tool", data: { toolCallId: "1", name: "write_file", status: "completed" } });
  await screen.findByRole("button", { name: "src/Cart.tsx" });
  push({ event: "file", data: { action: "delete", path: "src/main.tsx" } });
  await waitFor(() => { expect(screen.queryByRole("button", { name: "src/main.tsx" })).toBeNull(); });

  const { id: snapshotId, version } = project.commit("AI", { "src/App.tsx": "a", "src/Cart.tsx": "cart" });
  project.addTurn("Add a cart", "Adding it.", { snapshotId });
  push({ event: "snapshot", data: { snapshotId, version } });
  end();
  await waitFor(async () => { expect(await code()).toHaveProperty("value", "a"); });
  expect(button("src/Cart.tsx")).toBeDefined();
  await waitFor(() => { expect(screen.queryByRole("button", { name: "Stop" })).toBeNull(); });
  // Once, not both the live turn and the saved one.
  expect(screen.getAllByText("Add a cart")).toHaveLength(1);
  expect(screen.getAllByText("Adding it.")).toHaveLength(1);
});

it("stop ends the request and drops the staged files, but keeps what was said", async () => {
  const { server, project, user, push, send } = await start();
  await send();
  push({ event: "message", data: { delta: "Half" } });
  push({ event: "file", data: { action: "write", path: "half.ts", content: "x" } });
  await screen.findByRole("button", { name: "half.ts" });
  await user.click(button("Stop"));
  expect(server.callsTo("/chat/stream")[0]?.signal?.aborted).toBe(true);
  await waitFor(() => { expect(screen.queryByRole("button", { name: "half.ts" })).toBeNull(); });
  expect(screen.getByText("Half")).toBeDefined();
  expect(screen.getByText(/Stopped/)).toBeDefined();
  expect(await code()).toHaveProperty("readOnly", false);

  // The server saves it a moment later. It must not show up twice.
  project.addTurn("Add a cart", "Half", { status: "ABORTED" });
  act(() => { window.dispatchEvent(new Event("visibilitychange")); });
  await waitFor(() => { expect(screen.getAllByText("Half")).toHaveLength(1); });
});

it("says why a turn failed, also after the saved turn has loaded", async () => {
  const { project, push, end, send } = await start();
  await send();
  push({ event: "file", data: { action: "write", path: "half.ts", content: "x" } });
  await screen.findByRole("button", { name: "half.ts" });
  project.addTurn("Add a cart", "", { status: "FAILED" });
  push({ event: "error", data: { code: "AI_PROVIDER_FAILED", message: "The AI provider failed." } });
  end();
  await waitFor(() => { expect(button("Send")).toBeDefined(); });
  expect(screen.getByText("The AI provider failed.")).toBeDefined();
  expect(screen.getAllByText("Add a cart")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "half.ts" })).toBeNull();
});

it.each([
  ["QUOTA_EXCEEDED", "You have used today's tokens"],
  ["GENERATION_IN_PROGRESS", "Another reply is being written"],
] as const)("a refused message (%s) goes back into the box", async (code, message) => {
  const { server, input, send } = await start();
  server.on.set("POST /chat/stream", () => failure(code, message));
  await send("Do it");
  await screen.findByText(message);
  expect(input()).toHaveProperty("value", "Do it");
});

it("a broken connection ends the turn and says so", async () => {
  const { server, send } = await start();
  const stream = eventStream<ChatEvent>();
  server.on.set("POST /chat/stream", () => stream.response);
  await send();
  await screen.findByRole("button", { name: "Stop" });
  act(() => { stream.fail(); });
  await screen.findByText(/connection was lost/i);
  expect(button("Send")).toBeDefined();
});

it("does not send an empty message, or one that is too long", async () => {
  const { server, user, input } = await start();
  await user.type(input(), "   {Enter}");
  await user.click(input());
  await user.paste("x".repeat(8001));
  await user.type(input(), "{Enter}");
  expect(button("Send")).toHaveProperty("disabled", true);
  expect(server.callsTo("/chat/stream")).toEqual([]);
});

it("loads earlier messages on request", async () => {
  const server = new FakeServer();
  const project = server.addProject();
  for (let turn = 1; turn <= 30; turn++) project.addTurn(`Question ${String(turn)}`, "Answer");
  server.on.set("GET /messages", () => Response.json(project.messages.toReversed().slice(0, 50)));
  const { user } = await openProject(server, project);
  await screen.findByText("Question 30");
  expect(screen.queryByText("Question 1")).toBeNull();
  server.on.set("GET /messages", () => Response.json(project.messages.toReversed().slice(50)));
  await user.click(button("Load earlier messages"));
  await screen.findByText("Question 1");
});

/** The text of every step: what the AI thought, and then a row for each tool call. */
const steps = () => {
  const list = screen.queryByRole("list", { name: "Progress" });
  return [...(list?.children ?? [])].map((step) => [
    ...[...step.querySelectorAll("details")].map((one) => one.textContent),
    ...[...step.querySelectorAll("[data-tool]")].map((row) => row.textContent),
  ]);
};
type ToolData = Extract<ChatEvent, { event: "tool" }>["data"];
const tool = (toolCallId: string, name: ToolData["name"], status: ToolData["status"], more: Partial<ToolData> = {}): ChatEvent =>
  ({ event: "tool", data: { toolCallId, name, status, ...more } });

it("shows each step with its thinking and exact files, and keeps them once the turn is saved", async () => {
  const { project, user, push, end, send } = await start();
  await send();
  await screen.findByText("Working…");
  push({ event: "reasoning", data: { delta: "Look ", step: 1 } });
  push({ event: "reasoning", data: { delta: "first.", step: 1 } });
  const summary = await screen.findByText("Thinking…");
  expect(screen.queryByText("Working…")).toBeNull();
  expect(summary.closest("details")).toHaveProperty("open", false);
  await user.click(summary);
  expect(summary.closest("details")).toHaveProperty("open", true);

  // Known by name first, and then with its files.
  push(tool("1", "read_files", "started", { step: 1 }));
  await waitFor(() => { expect(steps()).toEqual([["ThoughtLook first.", "Reading files"]]); });
  push(tool("1", "read_files", "started", { step: 1, paths: ["src/App.tsx", "src/main.tsx"] }));
  await waitFor(() => { expect(steps()[0]?.[1]).toBe("Reading src/App.tsx, src/main.tsx"); });
  push(tool("1", "read_files", "completed", { step: 1, paths: ["src/App.tsx", "src/main.tsx"] }));
  push(tool("2", "write_file", "completed", { step: 2, paths: ["src/Cart.tsx"] }));
  push(tool("3", "delete_file", "completed", { step: 2, paths: ["src/main.tsx"] }));
  push(tool("4", "write_file", "failed", { step: 2, paths: ["../x"] }));
  const all = [
    ["ThoughtLook first.", "Read src/App.tsx, src/main.tsx"],
    ["Updated src/Cart.tsx", "Deleted src/main.tsx", "Could not update ../x"],
  ];
  await waitFor(() => { expect(steps()).toEqual(all); });
  await screen.findByText("Working…");

  const { id: snapshotId, version } = project.commit("AI", { "src/App.tsx": "a", "src/Cart.tsx": "c" });
  project.addTurn("Add a cart", "Added.", {
    snapshotId,
    snapshotVersion: version,
    toolCalls: [
      { name: "read_files", paths: ["src/App.tsx", "src/main.tsx"], status: "completed", step: 1 },
      { name: "write_file", paths: ["src/Cart.tsx"], status: "completed", step: 2 },
      { name: "delete_file", paths: ["src/main.tsx"], status: "completed", step: 2 },
      { name: "write_file", paths: ["../x"], status: "failed", step: 2 },
    ],
  });
  push({ event: "snapshot", data: { snapshotId, version } });
  await screen.findByText("Committed snapshot v2");
  end();
  await screen.findByText("Added."); // only the saved turn has it
  expect(steps()).toEqual(all);
  expect(screen.getAllByText("Committed snapshot v2")).toHaveLength(1);
  expect(screen.queryByText("Working…")).toBeNull();
});

it("shows no thinking if there was none", async () => {
  const { push, send } = await start();
  await send();
  push({ event: "message", data: { delta: "Hi" } });
  await screen.findByText("Hi");
  expect(screen.queryByText(/^Th(inking…|ought)$/)).toBeNull();
  expect(steps()).toEqual([]);
});

it("puts events without a step into the latest one", async () => {
  const { push, send } = await start();
  await send();
  push(tool("1", "list_files", "completed"));
  push(tool("2", "read_files", "completed", { step: 2, paths: [] }));
  push(tool("3", "delete_file", "started"));
  await waitFor(() => {
    expect(steps()).toEqual([
      ["Looked through the project"],
      ["Found none of the requested files", "Deleting a file"],
    ]);
  });
});

it("shortens a long list of files until it is opened", async () => {
  const { user, push, send } = await start();
  await send();
  push(tool("1", "read_files", "completed", { step: 1, paths: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"] }));
  await waitFor(() => { expect(steps()).toEqual([["Read a.ts, b.ts, c.ts and 2 more"]]); });
  await user.click(button("and 2 more"));
  expect(steps()).toEqual([["Read a.ts, b.ts, c.ts, d.ts, e.ts"]]);
});

it("a stopped turn has no call that still seems to run, and says that its files are gone", async () => {
  const { user, push, send } = await start();
  await send();
  push(tool("1", "write_file", "started", { step: 1, paths: ["half.ts"] }));
  await waitFor(() => { expect(steps()).toEqual([["Updating half.ts"]]); });
  await user.click(button("Stop"));
  await screen.findByText("Stopped. File changes from this turn were discarded.");
  expect(steps()).toEqual([["Did not finish updating half.ts"]]);
});

it("a failed turn says that its files are gone", async () => {
  const { push, end, send } = await start();
  await send();
  push({ event: "error", data: { code: "AI_PROVIDER_FAILED", message: "The AI provider failed." } });
  end();
  await screen.findByText("This turn did not finish. File changes from this turn were discarded.");
});

it("a broken connection does not claim that files were discarded", async () => {
  const { server, send } = await start();
  const stream = eventStream<ChatEvent>();
  server.on.set("POST /chat/stream", () => stream.response);
  await send();
  act(() => { stream.push(tool("1", "write_file", "completed", { step: 1, paths: ["a.ts"] })); });
  await waitFor(() => { expect(steps()).toEqual([["Updated a.ts"]]); });
  act(() => { stream.fail(); });
  await screen.findByText(/connection was lost/i);
  expect(screen.queryByText(/discarded|Committed/)).toBeNull();
});

it("shows what earlier turns did, also those saved by an older server", async () => {
  const server = new FakeServer();
  const project = server.addProject();
  const { id: snapshotId, version } = project.commit("AI", { "src/App.tsx": "a" });
  const toolCalls: ChatMessage["toolCalls"] = [{ name: "write_file", paths: ["src/App.tsx"], status: "completed" }];
  project.addTurn("One", "First.", { snapshotId, snapshotVersion: version, toolCalls });
  project.addTurn("Two", "Second.", { snapshotId });
  project.addTurn("Three", "Third.", { status: "ABORTED", toolCalls });
  await openProject(server, project);
  await screen.findByText("Committed snapshot v2");
  expect(screen.getByText("Saved as a new version.")).toBeDefined();
  expect(screen.getByText("Stopped. File changes from this turn were discarded.")).toBeDefined();
  expect(screen.getAllByText(/^Updated/)).toHaveLength(2);
});

it("warns that a turn ran out of steps, live and once it is saved", async () => {
  const { project, push, end, send } = await start();
  const warning = /ran out of steps/;
  await send();
  push(tool("1", "write_file", "completed", { step: MAX_TURN_STEPS - 1, paths: ["src/Cart.tsx"] }));
  const { id: snapshotId, version } = project.commit("AI", { "src/App.tsx": "a", "src/Cart.tsx": "c" });
  push(tool("2", "write_file", "completed", { step: MAX_TURN_STEPS, paths: ["src/Bag.tsx"] }));
  expect(screen.queryByText(warning)).toBeNull(); // not while it runs
  push({ event: "snapshot", data: { snapshotId, version } });
  await screen.findByText(warning);
  project.addTurn("Add a cart", "Saved form.", {
    snapshotId, snapshotVersion: version,
    toolCalls: [{ name: "write_file", paths: ["src/Bag.tsx"], status: "completed", step: MAX_TURN_STEPS }],
  });
  end();
  await screen.findByText("Saved form.");
  expect(screen.getAllByText(warning)).toHaveLength(1);
});

it("does not warn if the last step was a reply", async () => {
  const { project, push, end, send } = await start();
  await send();
  push(tool("1", "write_file", "completed", { step: MAX_TURN_STEPS - 1, paths: ["src/Cart.tsx"] }));
  push({ event: "reasoning", data: { delta: "All done.", step: MAX_TURN_STEPS } });
  const { id: snapshotId, version } = project.commit("AI", { "src/App.tsx": "a" });
  push({ event: "snapshot", data: { snapshotId, version } });
  end();
  await screen.findByText("Committed snapshot v2");
  expect(screen.queryByText(/ran out of steps/)).toBeNull();
});

it("starts a step over when the AI went silent, and forgets what the step had sent", async () => {
  const { project, push, end, send } = await start();
  await send();
  push({ event: "message", data: { delta: "First." } });
  push({ event: "tool", data: { toolCallId: "1", name: "write_file", status: "completed", step: 1, paths: ["src/Cart.tsx"] } });
  push({ event: "file", data: { action: "write", path: "src/Cart.tsx", content: "cart" } });
  push({ event: "tool", data: { toolCallId: "2", name: "write_file", status: "completed", step: 2, paths: ["src/Half.tsx"] } });
  push({ event: "file", data: { action: "write", path: "src/Half.tsx", content: "half" } });
  push({ event: "message", data: { delta: " Now the" } });
  await screen.findByRole("button", { name: "Open src/Half.tsx" });

  push({ event: "retry", data: { step: 2, replyLength: 6 } });
  await screen.findByText("The AI went silent. Trying again…");
  await screen.findByText("First.");
  expect(screen.queryByRole("button", { name: "Open src/Half.tsx" })).toBeNull();
  expect(button("Open src/Cart.tsx")).toBeDefined();
  expect(document.querySelectorAll("[data-tool]")).toHaveLength(1);

  push({ event: "message", data: { delta: " Done." } });
  await screen.findByText("First. Done.");
  expect(screen.queryByText(/went silent/)).toBeNull();
  const { id: snapshotId, version } = project.commit("AI", { "src/App.tsx": "a", "src/Cart.tsx": "cart" });
  push({ event: "snapshot", data: { snapshotId, version } });
  end();
  await screen.findByRole("button", { name: "Send" });
});
