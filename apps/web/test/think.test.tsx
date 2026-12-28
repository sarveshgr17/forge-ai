import { type ChatEvent, type ChatMessage, MAX_TURN_STEPS } from "@forge/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { activityLine, openProject, renderApp, section } from "./render.tsx";
import { eventStream, FakeServer, failure } from "./server.ts";

const toggle = () => screen.getByRole("button", { name: /^Think/ });
const isOn = () => toggle().getAttribute("aria-pressed") === "true";
const bodies = (server: FakeServer) => server.callsTo("/chat/stream").map(({ body }) => body);

async function start(think: { used: number; limit: number | null } = { used: 1, limit: 3 }) {
  const server = new FakeServer();
  server.billing.usage.think = think;
  const project = server.addProject();
  let stream = eventStream<ChatEvent>();
  server.on.set("POST /chat/stream", ({ signal }) => {
    const opened = eventStream<ChatEvent>();
    signal?.addEventListener("abort", () => { opened.fail(new DOMException("Aborted", "AbortError")); });
    stream = opened;
    return opened.response;
  });
  const { user } = await openProject(server, project);
  const push = (event: ChatEvent) => { act(() => { stream.push(event); }); };
  const end = () => { act(() => { stream.end(); }); };
  const send = async (message = "Add a cart") => {
    await user.type(screen.getByRole("textbox", { name: "Message" }), `${message}{Enter}`);
    await screen.findByRole("button", { name: "Stop" });
  };
  const finished = () => screen.findByRole("button", { name: "Send" });
  return { server, project, user, push, end, send, finished };
}

const check = (status: "started" | "passed" | "failed" | "skipped", step: number): ChatEvent =>
  ({ event: "check", data: { status, step } });
const checkRows = () => section("Outcome").filter((row) => /app/.test(row));
const openActivity = async (user: { click: (element: Element) => Promise<void> }) => { await user.click(await activityLine()); };

it("is off at first, and stays on once it was switched on", async () => {
  const { server, user, end, send, finished } = await start();
  await screen.findByRole("button", { name: "Think · 2 left today" });
  expect(isOn()).toBe(false);
  await send("One");
  end();
  await finished();
  await user.click(toggle());
  expect(isOn()).toBe(true);
  await send("Two");
  end();
  await finished();
  await send("Three");
  expect(bodies(server)).toEqual([{ message: "One" }, { message: "Two", think: true }, { message: "Three", think: true }]);
  end();
  await finished();
});

it("counts down after a message, and switches itself off when none is left", async () => {
  const { server, user, end, send, finished } = await start({ used: 2, limit: 3 });
  await user.click(await screen.findByRole("button", { name: "Think · 1 left today" }));
  await send("Last one");
  server.billing.usage.think = { used: 3, limit: 3 };
  end();
  await finished();
  const used = await screen.findByRole("button", { name: /Think · none left until midnight UTC/ });
  expect(used).toHaveProperty("disabled", true);
  expect(isOn()).toBe(false);
  await send("A normal one");
  expect(bodies(server).at(-1)).toEqual({ message: "A normal one" });
  end();
  await finished();
});

it("shows no count when there is no limit", async () => {
  await start({ used: 40, limit: null });
  expect(toggle().textContent).toBe("Think");
});

it("shows each build check and what the turn cost, live and once it is saved", async () => {
  const { project, user, push, end, send } = await start();
  await send();
  const write = (id: string, step: number): ChatEvent =>
    ({ event: "tool", data: { toolCallId: id, name: "write_file", status: "completed", step, paths: ["src/Cart.tsx"] } });
  push(write("1", 1));
  push(check("started", 2));
  await openActivity(user);
  await waitFor(() => { expect(checkRows()).toEqual(["Building the app to check it…"]); });
  expect(screen.queryByText("Working…")).toBeNull();
  push(check("failed", 2));
  await waitFor(() => { expect(checkRows()).toEqual(["The app did not build"]); });
  expect((await activityLine()).textContent).toBe("Activity: The app did not build. Fixing it…");
  push(write("2", 3));
  push(check("started", 4));
  push(check("passed", 4));
  await waitFor(() => { expect(checkRows()).toEqual(["The app did not build", "The app builds"]); });

  const { id: snapshotId, version } = project.commit("AI", { "src/App.tsx": "a" });
  push({ event: "usage", data: { tokens: 84_210 } });
  push({ event: "snapshot", data: { snapshotId, version } });
  await screen.findByText("8% of daily limit");
  project.addTurn("Add a cart", "Saved form.", {
    snapshotId, snapshotVersion: version, isThink: true, tokens: 84_210,
    checks: [{ status: "failed", step: 2 }, { status: "passed", step: 4 }],
    toolCalls: [{ name: "write_file", paths: ["src/Cart.tsx"], status: "completed", step: 1 }],
  });
  end();
  await screen.findByText("Saved form.");
  await openActivity(user);
  expect(checkRows()).toEqual(["The app did not build", "The app builds"]);
  expect(screen.getAllByText("8% of daily limit")).toHaveLength(1);
  expect(screen.queryByText(/still does not build/)).toBeNull();
});

it("shows the cost of a normal message without files too", async () => {
  const { push, end, send, finished } = await start();
  await send();
  push({ event: "message", data: { delta: "Hello." } });
  push({ event: "usage", data: { tokens: 1234 } });
  end();
  await finished();
  expect(screen.getByText("<1% of daily limit")).toBeDefined();
});

it("a check that was under way when the turn was stopped does not seem to go on", async () => {
  const { user, push, send, finished } = await start();
  await send();
  push(check("started", 2));
  await openActivity(user);
  await waitFor(() => { expect(checkRows()).toHaveLength(1); });
  await user.click(screen.getByRole("button", { name: "Stop" }));
  await finished();
  expect(checkRows()).toEqual(["Did not finish checking the app"]);
});

const saved = async (extra: Partial<ChatMessage>) => {
  const server = new FakeServer();
  const project = server.addProject();
  const { id: snapshotId } = project.commit("AI", { "src/App.tsx": "a" });
  project.addTurn("One", "First.", { snapshotId, snapshotVersion: 2, isThink: true, ...extra });
  const { user } = await openProject(server, project);
  await screen.findByText("First.");
  await openActivity(user);
};

it("warns if the app still does not build", async () => {
  await saved({ checks: [{ status: "failed", step: 2 }] });
  expect(screen.getByText(/still does not build/)).toBeDefined();
});

it("says that the app could not be checked, without blaming it", async () => {
  await saved({ checks: [{ status: "skipped", step: 2 }] });
  expect(checkRows()).toEqual(["The app could not be checked"]);
  expect(screen.queryByText(/still does not build/)).toBeNull();
});

it("warns if a turn reached its limit, but not after ten steps, which are fewer than it has", async () => {
  await saved({
    wasCutShort: true,
    toolCalls: [{ name: "write_file", paths: ["a.ts"], status: "completed", step: MAX_TURN_STEPS }],
  });
  expect(screen.getByText(/had to stop early/)).toBeDefined();
  expect(screen.queryByText(/ran out of steps/)).toBeNull();
});

it("goes along from the dashboard to the first message, and stays on there", async () => {
  const server = new FakeServer();
  server.billing.usage.think = { used: 0, limit: 3 };
  const stream = eventStream<ChatEvent>();
  server.on.set("POST /chat/stream", () => stream.response);
  const { user } = renderApp(server);
  await user.click(await screen.findByRole("button", { name: "Think · 3 left today" }));
  await user.type(screen.getByRole("textbox", { name: "Describe what you want to build" }), "A bakery{Enter}");
  await waitFor(() => { expect(bodies(server)).toEqual([{ message: "A bakery", think: true }]); });
  expect(isOn()).toBe(true);
  act(() => { stream.end(); });
  await screen.findByRole("button", { name: "Send" });
});

it("keeps the message if the server refuses to think", async () => {
  const { server, user } = await start();
  server.on.set("POST /chat/stream", () => failure("QUOTA_EXCEEDED", "You have used today's 3 Think messages."));
  await user.click(toggle());
  const input = screen.getByRole("textbox", { name: "Message" });
  await user.type(input, "Do it{Enter}");
  await screen.findByText(/today's 3 Think messages/);
  expect(input).toHaveProperty("value", "Do it");
});

it("the billing page counts the Think messages, if they are limited", async () => {
  const server = new FakeServer();
  server.billing.usage.think = { used: 1, limit: 3 };
  renderApp(server, "/billing");
  const card = (await screen.findByText("Think messages today")).parentElement;
  expect(within(card ?? document.body).getByText("1 of 3")).toBeDefined();
});
