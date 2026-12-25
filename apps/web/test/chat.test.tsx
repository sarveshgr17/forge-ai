import type { ChatEvent } from "@forge/shared";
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
