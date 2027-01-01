import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { APP_SESSION_HEADER } from "@forge/shared";
import { expect, it, onTestFinished, vi } from "vitest";
import { env, originOf, startProxy } from "./helpers.ts";

const SITE = "demo-abc123.apps.localhost:3002";
const SITE_ORIGIN = `http://${SITE}`;

/** The proxy with an API that answers as told. */
async function start({ status = 200, headers = {}, body = "answer" }: { status?: number; headers?: Record<string, string>; body?: string } = {}) {
  const asked: { method: string; url: string; headers: IncomingHttpHeaders; body: string }[] = [];
  const api = createServer((incoming, response) => {
    let text = "";
    incoming.on("data", (chunk: Buffer) => (text += chunk.toString()));
    incoming.on("end", () => {
      asked.push({ method: incoming.method ?? "", url: incoming.url ?? "", headers: incoming.headers, body: text });
      response.writeHead(status, headers).end(status === 304 ? undefined : body);
    });
  });
  await new Promise<void>((resolve) => { api.listen(0, "127.0.0.1", resolve); });
  onTestFinished(() => { api.close(); });
  const url = `http://127.0.0.1:${String((api.address() as AddressInfo).port)}`;
  const proxy = await startProxy({ overrides: { INTERNAL_API_URL: url } });
  /** Without the calls that keep a preview alive. */
  const calls = () => asked.filter((one) => /\/(?:apps|sites)\//.test(one.url));
  return { ...proxy, calls };
}

it("serves a published app to anybody, with the API's type and caching", async () => {
  const headers = { "content-type": "text/html", "cache-control": "no-cache", etag: '"x"', "x-internal": "secret" };
  const { send, calls } = await start({ headers, body: "<h1>Hi</h1>" });
  const answer = await send("/a%20b?q=1", { host: SITE });
  expect(answer).toMatchObject({ status: 200, body: "<h1>Hi</h1>" });
  expect(answer.headers).toMatchObject({
    "content-type": "text/html",
    etag: '"x"',
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  });
  expect(answer.headers["x-internal"]).toBeUndefined();
  expect(calls()[0]?.url).toBe("/internal/sites/demo-abc123/files?path=%2Fa%20b");
  expect(calls()[0]?.headers.authorization).toBe(`Bearer ${env.PREVIEW_API_TOKEN}`);
  expect((await send("/", { host: SITE, method: "HEAD" })).body).toBe("");
  expect(calls()[1]?.method).toBe("HEAD");
});

it("fails closed when the Redis rate limiter returns an error tuple", async () => {
  const { send, redis } = await start({ headers: { "content-type": "text/html" }, body: "<h1>Hi</h1>" });
  const multi = redis.multi.bind(redis);
  redis.multi = ((...args: Parameters<typeof multi>) => {
    const tx = multi(...args);
    vi.spyOn(tx, "exec").mockResolvedValue([[new Error("READONLY"), null], [null, 1]]);
    return tx;
  }) as typeof redis.multi;
  expect((await send("/", { host: SITE })).status).toBe(503);
});

it("answers 404 where there is no app, and 405 to anything but reading", async () => {
  const { send } = await start({ status: 404 });
  expect((await send("/", { host: SITE })).status).toBe(404);
  expect((await send("/", { host: SITE, method: "POST" })).status).toBe(405);
  expect((await send("/%2e%2e/x", { host: SITE })).status).toBe(400);
});

it("passes an app's requests to its own database, and turns the session into a cookie", async () => {
  const { send, calls } = await start({ headers: { [APP_SESSION_HEADER]: "new-session", "content-type": "application/json" }, body: "{}" });
  const answer = await send("/__forge/api/auth/sign-in", {
    host: SITE,
    method: "POST",
    headers: { "content-type": "application/json", origin: SITE_ORIGIN, cookie: "a=b; forge_app=old", [APP_SESSION_HEADER]: "forged", authorization: "Bearer forged" },
    body: '{"email":"a@b.test"}',
  });
  expect(calls()[0]).toMatchObject({ method: "POST", url: "/internal/apps/live/demo-abc123/auth/sign-in", body: '{"email":"a@b.test"}' });
  expect(calls()[0]?.headers).toMatchObject({ [APP_SESSION_HEADER]: "old", authorization: `Bearer ${env.PREVIEW_API_TOKEN}` });
  const [cookie] = answer.headers["set-cookie"] ?? [];
  expect(cookie).toMatch(/^forge_app=new-session; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/);
  expect(answer.headers["content-security-policy"]).toBe("default-src 'none'; frame-ancestors 'none'");
  expect(answer.headers["referrer-policy"]).toBe("no-referrer");
  expect(answer.headers[APP_SESSION_HEADER]).toBeUndefined();
});

it("removes the cookie when the session is over", async () => {
  const { send } = await start({ status: 204, headers: { [APP_SESSION_HEADER]: "" } });
  const answer = await send("/__forge/api/auth/sign-out", { host: SITE, method: "POST" });
  expect(answer.headers["set-cookie"]?.[0]).toContain("forge_app=; Path=/; Max-Age=0");
});

it("lets nobody use a preview's database without access to the preview", async () => {
  const { send, signIn, calls, slug } = await start({ body: "[]" });
  expect((await send("/__forge/api/data/notes")).status).toBe(401);
  expect(calls()).toEqual([]);
  const cookie = await signIn();
  expect((await send("/__forge/api/data/notes?limit=5", { headers: { cookie } })).status).toBe(200);
  expect(calls()[0]?.url).toBe(`/internal/apps/preview/${slug}/data/notes?limit=5`);
  expect(JSON.stringify(calls()[0]?.headers)).not.toContain("forge_preview");
  const answer = await send("/__forge/api/data/notes", { headers: { cookie, origin: SITE_ORIGIN } });
  expect(answer.status).toBe(403);
});

it("refuses other sites, and paths that are not the database's", async () => {
  const { send, calls } = await start();
  const path = "/__forge/api/data/notes";
  expect((await send(path, { host: SITE, headers: { origin: originOf("x".repeat(24)) } })).status).toBe(403);
  expect((await send(path, { host: SITE, headers: { origin: "http://other-abc123.apps.localhost:3002" } })).status).toBe(403);
  for (const bad of ["/__forge/other", "/__forge/api/", "/__forge/api/data//x", "/__forge/api/data/a%2Fb", "/__forge/open?ticket=x"]) {
    expect((await send(bad, { host: SITE })).status, bad).toBeGreaterThanOrEqual(400);
  }
  expect(calls()).toEqual([]);
});

it("refuses too much data", async () => {
  const { send, calls } = await start();
  const answer = await send("/__forge/api/data/notes", { host: SITE, method: "POST", body: "x".repeat(200_000) });
  expect(answer.status).toBe(413);
  expect(calls()).toEqual([]);
});

it("does not show the app's code who is signed in to it", async () => {
  const { send, signIn, seen } = await start();
  await send("/", { headers: { cookie: `${await signIn()}; forge_app=session; theme=dark` } });
  expect(seen[0]?.headers.cookie).toBe("theme=dark");
});
