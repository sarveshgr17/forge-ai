import type { DeployEvent } from "@forge/shared";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { button, openProject } from "./render.tsx";
import { eventStream, FakeServer, failure, SLUG } from "./server.ts";

afterEach(() => { vi.useRealTimers(); });

async function start({ hasPreview = false, versions = 1 } = {}) {
  const server = new FakeServer();
  server.hasPreview = hasPreview;
  const project = server.addProject();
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

it("says when the preview lacks a restored version, which only a deploy brings", async () => {
  const { server, user, end, push } = await start({ hasPreview: true, versions: 2 });
  await frame();
  expect(screen.queryByText(/does not include/)).toBeNull();
  await user.click(button("History"));
  await user.click(await screen.findByRole("button", { name: "Restore version 1" }));
  await screen.findByRole("button", { name: "Restore version 2" });
  await user.keyboard("{Escape}");
  await screen.findByText(/does not include/);

  await user.click(button("Deploy again"));
  await waitFor(() => { expect(server.callsTo("/stream")).toHaveLength(1); });
  push({ event: "ready", data: { slug: SLUG } });
  end();
  await frame();
  expect(screen.queryByText(/does not include/)).toBeNull();
});
