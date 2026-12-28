import { deployEventSchema } from "@forge/shared";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { createApi } from "../src/lib/api.ts";
import { createAuth } from "../src/lib/auth.ts";

const USER = {
  id: "0199b2a0-0000-7000-8000-000000000001",
  email: "ada@example.com",
  name: "Ada",
  createdAt: "2026-01-01T00:00:00.000Z", isEmailVerified: true,
};
const TOKEN = "secret-access-token";

function start(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = input as string;
    if (url === "/api/auth/refresh") return Response.json({ user: USER, accessToken: TOKEN });
    return answer(url, init);
  });
  const auth = createAuth({ fetch });
  return { auth, api: createApi(auth, fetch), fetch };
}

it("sends the token as a header, and never stores it", async () => {
  const { api, fetch } = start(() => Response.json({ ok: true }));
  await api.json("/api/x", z.object({ ok: z.boolean() }), { method: "PUT", body: { a: 1 } });
  const [, init] = fetch.mock.calls.at(-1) ?? [];
  expect(init).toMatchObject({ method: "PUT", body: '{"a":1}' });
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
  expect(fetch.mock.calls.map(([url]) => url as string).join()).not.toContain(TOKEN);
  const stored = [localStorage, sessionStorage].flatMap((storage) => Object.entries(storage));
  expect(stored).toEqual([]);
  expect(document.cookie).toBe("");
});

it("turns an error answer into its code and message", async () => {
  const error = { code: "STALE_SNAPSHOT", message: "The project has changed" };
  const { api } = start(() => Response.json({ error }, { status: 409 }));
  await expect(api.request("/api/x")).rejects.toMatchObject({ ...error, status: 409 });
});

it("explains an answer that is not from the API, and a connection that failed", async () => {
  const gateway = start(() => new Response("<h1>Bad gateway</h1>", { status: 502 }));
  await expect(gateway.api.request("/api/x")).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  const offline = start(() => { throw new TypeError("Failed to fetch"); });
  await expect(offline.api.request("/api/x")).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
});

it("streams typed events", async () => {
  const { api } = start(() => new Response("event: queued\ndata: {}\n\nevent: syncing\ndata: {}\n\n"));
  const events = await api.stream("/api/x", deployEventSchema);
  expect(await Array.fromAsync(events)).toEqual([
    { event: "queued", data: {} },
    { event: "syncing", data: {} },
  ]);
});

it("an abort stays an abort", async () => {
  const { api } = start((_url, init) => {
    init.signal?.throwIfAborted();
    return new Response();
  });
  const signal = AbortSignal.abort();
  await expect(api.request("/api/x", { signal })).rejects.toMatchObject({ name: "AbortError" });
});
