import type { ChatEvent, DeployEvent, ProjectRole } from "@forge/shared";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { button, openProject } from "./render.tsx";
import { eventStream, FakeServer, failure, SLUG } from "./server.ts";

afterEach(() => { vi.useRealTimers(); });

async function start({ hasPreview = false, versions = 1, role = "OWNER" }: { hasPreview?: boolean; versions?: number; role?: ProjectRole } = {}) {
  const server = new FakeServer();
  server.hasPreview = hasPreview;
  const project = server.addProject("Shop", role);
  while (project.history.length < versions) project.commit("MANUAL", project.head.files);
  let stream = eventStream<DeployEvent>();
  server.on.set("GET /deploy/job-1/stream", () => {
    stream = eventStream<DeployEvent>();
    return stream.response;
  });
  const { user } = await openProject(server, project);
  await user.click(screen.getByRole("tab", { name: "Preview" }));
  const push = (event: DeployEvent) => { act(() => { stream.push(event); }); };
  return { server, project, user, push, end: () => { act(() => { stream.end(); }); } };
}

const frame = () => screen.findByTitle<HTMLIFrameElement>("Preview");
const tickets = (server: FakeServer) => server.callsTo("/preview-ticket").length;

it("opens a preview that is already running, always in a sandbox", async () => {
  await start({ hasPreview: true });
  const iframe = await frame();
  expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-same-origin");
  expect(iframe.src).toMatch(new RegExp(`^http://${SLUG}\\.preview\\.localhost:3002/__forge/open\\?ticket=`));
});

it("deploys, shows each step from the stream, and then the preview", async () => {
  const { server, user, push, end } = await start();
  await user.click(await screen.findByRole("button", { name: "Run preview" }));
  push({ event: "queued", data: {} });
  await waitFor(() => { expect(current()).toMatch(/Waiting/); });
  push({ event: "provisioning", data: {} });
  await waitFor(() => { expect(current()).toMatch(/sandbox/); });
  push({ event: "syncing", data: {} });
  push({ event: "installing", data: {} });
  await waitFor(() => { expect(current()).toMatch(/Installing/); });
  expect(screen.queryByTitle("Preview")).toBeNull();

  server.hasPreview = true;
  push({ event: "ready", data: { slug: SLUG } });
  end();
  expect((await frame()).getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-same-origin");
  // Progress came from one stream, not from asking again and again.
  expect(server.callsTo("/stream")).toHaveLength(1);
});
const current = () => document.querySelector('[aria-current="step"]')?.textContent ?? "";

it("shows why a deploy failed, and can try again", async () => {
  const { user, push } = await start();
  await user.click(await screen.findByRole("button", { name: "Run preview" }));
  push({ event: "failed", data: { code: "DEPLOY_FAILED", message: "npm install failed." } });
  await screen.findByText("npm install failed.");
  await screen.findByRole("button", { name: "Run preview" });
});

it("shows why a deploy was refused", async () => {
  const { server, user } = await start();
  server.on.set("POST /deploy", () => failure("SANDBOX_LIMIT_REACHED", "You have two previews running"));
  await user.click(await screen.findByRole("button", { name: "Run preview" }));
  await screen.findByText("You have two previews running");
});

it("reconnects to a deploy whose stream broke, without starting another", async () => {
  const { server, user, push, end } = await start();
  await user.click(await screen.findByRole("button", { name: "Run preview" }));
  push({ event: "queued", data: {} });
  end();
  await user.click(await screen.findByRole("button", { name: "Reconnect" }));
  server.hasPreview = true;
  push({ event: "ready", data: { slug: SLUG } });
  await frame();
  expect(server.callsTo("/deploy")).toHaveLength(1);
});

it("never opens a used ticket again", async () => {
  const { server, user } = await start({ hasPreview: true });
  const first = (await frame()).src;
  await user.click(screen.getByRole("tab", { name: "Code" }));
  await user.click(screen.getByRole("tab", { name: "Preview" }));
  // The same frame, which was only hidden.
  expect((await frame()).src).toBe(first);
  expect(tickets(server)).toBe(1);
  await user.click(button("Reload preview"));
  await waitFor(async () => { expect((await frame()).src).not.toBe(first); });
  expect(tickets(server)).toBe(2);
});

it("gets a new ticket before the preview's cookie ends after an hour, also in the background", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const server = new FakeServer();
  server.hasPreview = true;
  const { user } = await openProject(server, server.addProject());
  await user.click(screen.getByRole("tab", { name: "Preview" }));
  const first = (await screen.findByTitle<HTMLIFrameElement>("Preview")).src;
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(() => vi.advanceTimersByTimeAsync(45 * 60_000));
  expect(tickets(server)).toBe(1);
  await act(() => vi.advanceTimersByTimeAsync(14 * 60_000));
  expect(tickets(server)).toBe(2);
  expect((await screen.findByTitle<HTMLIFrameElement>("Preview")).src).not.toBe(first);
  vi.restoreAllMocks();
});

it("offers to run it again once the preview has ended", async () => {
  const { server, user } = await start({ hasPreview: true });
  await frame();
  server.hasPreview = false;
  await user.click(button("Reload preview"));
  await screen.findByRole("button", { name: "Run preview" });
  expect(screen.queryByTitle("Preview")).toBeNull();
});

it("does not ask for a new deploy after a restore, because the preview follows by itself", async () => {
  const { user } = await start({ hasPreview: true, versions: 2 });
  await frame();
  await user.click(button("History"));
  await user.click(await screen.findByRole("button", { name: "Restore version 1" }));
  await screen.findByRole("button", { name: "Restore version 2" });
  await user.keyboard("{Escape}");
  expect(screen.queryByText(/does not include/)).toBeNull();
  await screen.findByRole("button", { name: "Deploy again" });
});

it("stops a running preview", async () => {
  const { server, user } = await start({ hasPreview: true });
  await frame();
  await user.click(button("Stop preview"));
  await screen.findByRole("button", { name: "Run preview" });
  expect(screen.queryByTitle("Preview")).toBeNull();
  expect(server.calls.filter(({ method, path }) => method === "DELETE" && path.endsWith("/deploy"))).toHaveLength(1);
});

it("stops a preview that is still starting, without calling that a failure", async () => {
  const { user, push } = await start();
  await user.click(await screen.findByRole("button", { name: "Run preview" }));
  push({ event: "installing", data: {} });
  await waitFor(() => { expect(current()).toMatch(/Installing/); });
  await user.click(button("Stop preview"));
  await screen.findByRole("button", { name: "Run preview" });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("says so when a preview could not be stopped, and keeps showing it", async () => {
  const { server, user } = await start({ hasPreview: true });
  await frame();
  server.on.set("DELETE /deploy", () => failure("SERVICE_UNAVAILABLE", "Try that again later"));
  await user.click(button("Stop preview"));
  await screen.findByText("Try that again later");
  await frame();
});

it("viewers cannot stop a preview", async () => {
  await start({ hasPreview: true, role: "VIEWER" });
  await frame();
  expect(screen.queryByRole("button", { name: "Stop preview" })).toBeNull();
});

const FAILED: DeployEvent = {
  event: "failed",
  data: { code: "DEPLOY_FAILED", message: "npm install failed.", output: "E404 <b>no-such-package</b>" },
};

it("shows what the app printed, as text, and has the AI fix it", async () => {
  const { server, user, push } = await start();
  const chat = eventStream<ChatEvent>();
  server.on.set("POST /chat/stream", () => chat.response);
  await user.click(await screen.findByRole("button", { name: "Run preview" }));
  push(FAILED);
  await screen.findByText("E404 <b>no-such-package</b>");
  await user.click(button("Fix with AI"));
  await screen.findByRole("button", { name: "Stop" });
  const [call] = server.callsTo("/chat/stream");
  const { message } = call?.body as { message: string };
  expect(message).toContain("npm install failed.");
  expect(message).toContain("E404 <b>no-such-package</b>");
  expect(message.length).toBeLessThan(8000);
  // One turn at a time.
  expect(button("Fix with AI")).toHaveProperty("disabled", true);
  act(() => { chat.end(); });
  await screen.findByRole("button", { name: "Send" });
});

it("does not offer the AI a failure that is not the app's", async () => {
  const { user, push } = await start();
  await user.click(await screen.findByRole("button", { name: "Run preview" }));
  push({ event: "failed", data: { code: "DEPLOY_FAILED", message: "The connection to npm was lost." } });
  await screen.findByText("The connection to npm was lost.");
  expect(screen.queryByRole("button", { name: "Fix with AI" })).toBeNull();
});

it.each([window.location.origin, "ftp://preview.example.com"])("refuses to frame an unsafe preview at %s", async (origin) => {
  const server = new FakeServer();
  server.hasPreview = true;
  server.on.set("POST /preview-ticket", () =>
    Response.json({ url: `${origin}/__forge/open?ticket=abc`, expiresAt: "2026-12-25T12:00:00.000Z" }),
  );
  const { user } = await openProject(server, server.addProject());
  await user.click(screen.getByRole("tab", { name: "Preview" }));
  await screen.findByText("The preview address is not safe to open.");
  expect(screen.queryByTitle("Preview")).toBeNull();
});
