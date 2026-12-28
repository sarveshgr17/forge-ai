import { type ChatEvent, type ChatMessage, MAX_TURN_STEPS, type ProjectRole } from "@forge/shared";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { button, openProject } from "./render.tsx";
import { BOB, eventStream, FakeServer } from "./server.ts";

const outOfSteps: Partial<ChatMessage> = {
  toolCalls: [{ name: "write_file", paths: ["a.ts"], status: "completed", step: MAX_TURN_STEPS }],
};
const continues = () => screen.queryAllByRole("button", { name: "Continue" });

async function saved(turns: Partial<ChatMessage>[], { used = 250_000, role = "OWNER" }: { used?: number; role?: ProjectRole } = {}) {
  const server = new FakeServer();
  server.billing.usage = { usedTokens: used, limitTokens: 1_000_000, think: { used: 0, limit: 3 } };
  const project = server.addProject("Shop", role);
  const { id: snapshotId } = project.commit("AI", { "src/App.tsx": "a" });
  turns.forEach((extra, index) => { project.addTurn("Go", `Reply ${String(index)}.`, { snapshotId, snapshotVersion: 2, ...extra }); });
  const stream = eventStream<ChatEvent>();
  server.on.set("POST /chat/stream", () => stream.response);
  const { user } = await openProject(server, project);
  await screen.findByText(`Reply ${String(turns.length - 1)}.`);
  const sent = () => server.callsTo("/chat/stream").map(({ body }) => body);
  return { server, user, sent, stream };
}

it("goes on with one click, and only from the last message", async () => {
  const { user, sent, stream } = await saved([outOfSteps, outOfSteps]);
  expect(screen.getAllByText(/ran out of steps/)).toHaveLength(2);
  expect(continues()).toHaveLength(1);
  await user.click(button("Continue"));
  await waitFor(() => { expect(sent()).toEqual([{ message: "continue" }]); });
  expect(continues()).toHaveLength(0); // while it runs
  act(() => { stream.end(); });
  await screen.findByRole("button", { name: "Send" });
});

it("goes on with Think if that is switched on", async () => {
  const { user, sent, stream } = await saved([{ ...outOfSteps, checks: [{ status: "failed", step: 10 }] }]);
  await user.click(await screen.findByRole("button", { name: /^Think/ }));
  await user.click(button("Continue"));
  await waitFor(() => { expect(sent()).toEqual([{ message: "continue", think: true }]); });
  act(() => { stream.end(); });
  await screen.findByRole("button", { name: "Send" });
});

it("does not offer it to viewers", async () => {
  await saved([outOfSteps], { role: "VIEWER" });
  expect(screen.getByText(/ran out of steps/)).toBeDefined();
  expect(continues()).toHaveLength(0);
});

it("does not offer it after a turn that is done", async () => {
  await saved([{}]);
  expect(screen.queryByText(/ran out of steps/)).toBeNull();
  expect(continues()).toHaveLength(0);
});

it("shows no cost for a turn of somebody else, whose limit is not known", async () => {
  const server = new FakeServer();
  server.billing.usage.limitTokens = 1_000_000;
  const project = server.addProject();
  project.addTurn("Mine", "First.", { tokens: 50_000 });
  project.addTurn("Theirs", "Second.", { tokens: 70_000 });
  project.messages = project.messages.map((one) => (one.content === "Theirs" ? { ...one, authorId: BOB.userId } : one));
  await openProject(server, project);
  await screen.findByText("5% of daily limit");
  expect(screen.queryByText("7% of daily limit")).toBeNull();
});

it("says that the day's tokens ran out, and offers to go on only once there are new ones", async () => {
  const cut = { ...outOfSteps, wasCutShort: true, isOutOfTokens: true };
  const { server } = await saved([cut], { used: 990_000 });
  expect(await screen.findByText(/AI limit was reached, so this may be unfinished.*saved.*midnight UTC/)).toBeDefined();
  await waitFor(() => { expect(continues()).toHaveLength(0); });
  server.billing.usage.usedTokens = 0;
  act(() => { window.dispatchEvent(new Event("visibilitychange")); });
  await screen.findByRole("button", { name: "Continue" });
});

it("shows what was used today, and warns when little is left", async () => {
  const { server } = await saved([{}]);
  const line = await screen.findByRole("link", { name: "25% of today’s AI limit used" });
  expect(line.getAttribute("href")).toBe("/billing");
  expect(line.className).not.toContain("text-warning-fg");
  server.billing.usage.usedTokens = 800_000;
  act(() => { window.dispatchEvent(new Event("visibilitychange")); });
  await waitFor(() => { expect(line.textContent).toBe("80% of today’s AI limit used"); });
  expect(line.className).toContain("text-warning-fg");
});
