import type { DataOverview, PublishEvent, PublishState } from "@forge/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { button, openProject } from "./render.tsx";
import { eventStream, FakeServer } from "./server.ts";

const LIVE = { url: "http://shop-abc123.apps.localhost:3002", version: 1, publishedAt: "2026-12-25T12:00:00.000Z" };
const QUEUED: PublishState = { live: null, latest: { status: "QUEUED", version: 1, error: null } };
const READY: PublishState = { live: LIVE, latest: { status: "READY", version: 1, error: null } };

async function open(server: FakeServer, project = server.addProject()) {
  const { user } = await openProject(server, project);
  await user.click(button("Publish"));
  return { user, project, dialog: within(await screen.findByRole("dialog", { name: "Publish" })) };
}

it("publishes, follows the build, and shows the link", async () => {
  const server = new FakeServer();
  const stream = eventStream<PublishEvent>();
  server.on.set("POST /publish", () => Response.json(QUEUED, { status: 202 }));
  server.on.set("GET /publish/stream", () => stream.response);
  const { user, dialog } = await open(server);
  await user.click(await dialog.findByRole("button", { name: "Publish" }));
  await dialog.findByText(/Waiting for a free builder/);
  stream.push({ event: "publish", data: { live: null, latest: { status: "BUILDING", version: 1, error: null } } });
  await dialog.findByText(/Building version 1/);
  stream.push({ event: "publish", data: READY });
  stream.end();
  await dialog.findByText(LIVE.url);
  expect(dialog.getByRole("link", { name: "Open" })).toHaveProperty("href", `${LIVE.url}/`);
});

it("shows why a build failed, and lets the AI fix it", async () => {
  const server = new FakeServer();
  server.publish = { live: LIVE, latest: { status: "FAILED", version: 2, error: "src/App.tsx\nerror TS1" } };
  const { user, dialog } = await open(server);
  await dialog.findByText(/still live/);
  server.on.set("POST /chat/stream", () => eventStream().response);
  await user.click(dialog.getByRole("button", { name: "Fix with AI" }));
  await waitFor(() => { expect(JSON.stringify(server.callsTo("/chat/stream")[0]?.body)).toContain("error TS1"); });
});

it("takes an app offline after asking", async () => {
  const server = new FakeServer();
  server.publish = READY;
  const { user, dialog } = await open(server);
  await user.click(await dialog.findByRole("button", { name: "Take offline" }));
  await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Take offline" }));
  await waitFor(() => { expect(server.publish.live).toBeNull(); });
  await dialog.findByText(/not public yet/);
});

it("only shows an editor what is live, and no data", async () => {
  const server = new FakeServer();
  server.publish = READY;
  const { dialog } = await open(server, server.addProject("Shop", "EDITOR"));
  await dialog.findByText(LIVE.url);
  expect(dialog.queryByRole("button", { name: /Publish|offline/ })).toBeNull();
  expect(screen.queryByRole("tab", { name: "Data", hidden: true })).toBeNull();
});

it("shows the owner what people entered, for the preview and the published app", async () => {
  const server = new FakeServer();
  const project = server.addProject();
  const id = randomUUID();
  let overview: DataOverview = {
    isEnabled: true, collections: [{ name: "todos", access: "private", count: 1 }], users: 1, usedBytes: 100, limitBytes: 20 * 1024 * 1024,
  };
  server.on.set("GET /data", () => Response.json(overview));
  server.on.set("GET /data/records", () =>
    Response.json(overview.collections[0]?.count ? [{ id, data: { title: "Buy milk", done: false }, ownerEmail: "bob@example.com", createdAt: LIVE.publishedAt }] : []));
  server.on.set(`DELETE /data/records/${id}`, () => {
    overview = { ...overview, collections: [{ name: "todos", access: "private", count: 0 }] };
    return new Response(null, { status: 204 });
  });
  const { user } = await openProject(server, project);
  await user.click(screen.getByRole("tab", { name: "Data" }));
  const row = await screen.findByRole("row", { name: /Buy milk.*bob@example.com/ });
  await user.click(within(row).getByRole("button", { name: "Delete this item" }));
  await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
  await screen.findByText("Nothing here yet.");

  overview = { ...overview, isEnabled: false, collections: [], users: 0 };
  await user.click(button("Published"));
  await screen.findByText("The published app has no database.");
});
