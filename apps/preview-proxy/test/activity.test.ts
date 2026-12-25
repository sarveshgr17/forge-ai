import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { env, outcomeOf, startFakeApi, startProxy } from "./helpers.ts";

async function start(activityIntervalMs?: number) {
  const api = await startFakeApi();
  const overrides = { INTERNAL_API_URL: api.url };
  const proxy = await startProxy({
    overrides,
    ...(activityIntervalMs !== undefined && { activityIntervalMs }),
  });
  return { ...proxy, api };
}

it("a request tells the API that the sandbox is in use, with the proxy's own token", async () => {
  const { send, signIn, api, sessionId } = await start();
  await send("/", { headers: { cookie: await signIn() } });
  await vi.waitFor(() => { expect(api.calls).toHaveLength(1); });
  expect(api.calls[0]).toEqual({
    method: "POST",
    url: `/internal/sandboxes/${sessionId}/activity`,
    authorization: `Bearer ${env.PREVIEW_API_TOKEN}`,
  });
});

it("a refused request does not", async () => {
  const { send, api } = await start();
  await send("/");
  await send("/", { headers: { cookie: "forge_preview=x" } });
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  expect(api.calls).toEqual([]);
});

it("many requests make one report per interval, and each sandbox has its own", async () => {
  const { send, signIn, api, addRoute } = await start(300);
  const other = await addRoute();
  const cookie = await signIn();
  await Promise.all(Array.from({ length: 20 }, () => send("/", { headers: { cookie } })));
  const host = `${other.slug}.preview.localhost`;
  await send("/", { host, headers: { cookie: await signIn(other.slug) } });
  await vi.waitFor(() => { expect(api.calls).toHaveLength(2); });
  expect(new Set(api.calls.map(({ url }) => url)).size).toBe(2);

  await new Promise((resolve) => { setTimeout(resolve, 350); });
  await send("/", { headers: { cookie } });
  await vi.waitFor(() => { expect(api.calls).toHaveLength(3); });
});

it("an open WebSocket counts while the browser sends something, such as Vite's pings", async () => {
  const { connect, signIn, api } = await start(50);
  const ws = connect("/", { cookie: await signIn() });
  await outcomeOf(ws);
  await vi.waitFor(() => { expect(api.calls).toHaveLength(1); });
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  expect(api.calls).toHaveLength(1);
  ws.send('{"type":"ping"}');
  await once(ws, "message");
  await vi.waitFor(() => { expect(api.calls).toHaveLength(2); });
});

it("previews keep working when the API is down or refuses", async () => {
  const { send, signIn, api } = await start(1);
  const headers = { cookie: await signIn() };
  api.state.status = 500;
  expect((await send("/", { headers })).status).toBe(200);
  await vi.waitFor(() => { expect(api.calls).toHaveLength(1); });

  const offline = await startProxy(); // its API address refuses connections
  expect((await offline.send("/", { headers: { cookie: await offline.signIn() } })).status).toBe(200);
});
