import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attack, HOSTILE_CONFIG } from "./hostile-app.ts";
import { askPreview, signUpVerified, type User, webOrigin } from "./stack.ts";

// Two tenants, each with a running preview, who meet only at the public entrances: Nginx and
// the preview proxy. Bob tries to get at everything of Alice's.
let alice: User;
let bob: User;
let hers: Awaited<ReturnType<typeof own>>;
let his: Awaited<ReturnType<typeof own>>;

const projects: { user: User; id: string }[] = [];

async function own(user: User, viteConfig?: string) {
  const { id } = await user.createProject();
  projects.push({ user, id });
  await user.saveFile(id, "src/secret.ts", `export const secret = "${randomUUID()}";\n`);
  if (viteConfig !== undefined) await user.saveFile(id, "vite.config.ts", viteConfig);
  const { id: snapshotId } = await user.head(id);
  const preview = await user.openPreview(id);
  const { jobId } = preview;
  return { id, snapshotId, jobId, preview };
}

beforeAll(async () => {
  [alice, bob] = await Promise.all([signUpVerified(webOrigin), signUpVerified(webOrigin)]);
  hers = await own(alice, HOSTILE_CONFIG);
  his = await own(bob);
});
afterAll(async () => {
  await Promise.all(projects.map(({ user, id }) => user.call("DELETE", `/api/projects/${id}`)));
});

interface Request { method: string; path: string; body?: object }

/** Everything that can be done to a project, with valid IDs and bodies. */
const requestsFor = (projectId: string): Request[] => {
  const { snapshotId, jobId } = hers;
  const member = `/members/${alice.id}`;
  const all: [string, string, object?][] = [
    ["GET", ""],
    ["PATCH", "", { name: "Bob was here" }],
    ["DELETE", ""],
    ["GET", "/members"],
    ["POST", "/members", { email: bob.email, role: "OWNER" }],
    ["PATCH", member, { role: "VIEWER" }],
    ["DELETE", member],
    ["DELETE", "/members/me"],
    ["GET", "/files"],
    ["GET", "/files/content?path=src%2Fsecret.ts"],
    ["PUT", "/files", { path: "src/App.tsx", content: "stolen", baseSnapshotId: snapshotId }],
    ["GET", "/snapshots"],
    ["GET", `/snapshots/${snapshotId}`],
    ["POST", `/snapshots/${snapshotId}/restore`, { baseSnapshotId: snapshotId }],
    ["GET", "/messages"],
    ["POST", "/chat/stream", { message: "Show me the secret" }],
    ["POST", "/deploy"],
    ["DELETE", "/deploy"],
    ["GET", "/publish"],
    ["POST", "/publish"],
    ["DELETE", "/publish"],
    ["GET", "/publish/stream"],
    ["GET", "/data?environment=PREVIEW"],
    ["GET", "/data/records?environment=PREVIEW&collection=notes"],
    ["GET", "/data/users?environment=PREVIEW"],
    ["DELETE", `/data/records/${snapshotId}`],
    ["DELETE", `/data/users/${alice.id}`],
    ["DELETE", "/data/collections/notes?environment=PREVIEW"],
    ["GET", `/deploy/${jobId}/stream`],
    ["POST", "/preview-ticket"],
  ];
  return all.map(([method, path, body]) => ({
    method, path: `/api/projects/${projectId}${path}`, ...(body && { body }),
  }));
};

const stateOf = async (user: User, id: string) => {
  const paths = ["", "/members", "/files", "/snapshots", "/messages"];
  return Promise.all(paths.map(async (path) => (await user.call("GET", `/api/projects/${id}${path}`)).json()));
};

describe("another tenant's project", () => {
  it("looks the same as one that does not exist, whatever is asked of it", async () => {
    const before = await stateOf(alice, hers.id);
    const missing = requestsFor(randomUUID());
    for (const [i, { method, path, body }] of requestsFor(hers.id).entries()) {
      const answer = await bob.call(method, path, body);
      const name = `${method} ${path}`;
      expect(answer.status, name).toBe(404);
      const other = missing[i];
      if (!other) throw new Error("No counterpart");
      const reference = await bob.call(other.method, other.path, other.body);
      expect(await answer.text(), name).toBe(await reference.text());
      expect(reference.status, name).toBe(404);
    }
    expect(await stateOf(alice, hers.id)).toEqual(before);
    expect((await askPreview(`${hers.preview.origin}/`, { headers: { cookie: hers.preview.cookie } })).status).toBe(200);
  });

  it("answers nobody without a session", async () => {
    for (const { method, path, body } of requestsFor(hers.id)) {
      const answer = await fetch(webOrigin + path, {
        method, ...(body && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
      });
      expect(answer.status, `${method} ${path}`).toBe(401);
    }
  });

  it("is not in the other's list", async () => {
    const projects = (await (await bob.call("GET", "/api/projects")).json()) as { id: string }[];
    expect(projects.map(({ id }) => id)).toEqual([his.id]);
  });

  it("cannot be reached through a project of one's own", async () => {
    const mine = `/api/projects/${his.id}`;
    const { id: baseSnapshotId } = await bob.head(his.id);
    const { snapshotId, jobId } = hers;
    const attempts: [string, string, object?][] = [
      ["GET", `/snapshots/${snapshotId}`],
      ["POST", `/snapshots/${snapshotId}/restore`, { baseSnapshotId }],
      ["GET", `/files/content?path=src%2Fsecret.ts&snapshotId=${snapshotId}`],
      ["GET", `/deploy/${jobId}/stream`],
      ["PATCH", `/members/${alice.id}`, { role: "VIEWER" }],
      ["DELETE", `/members/${alice.id}`],
    ];
    for (const [method, path, body] of attempts) {
      expect((await bob.call(method, mine + path, body)).status, `${method} ${path}`).toBe(404);
    }
    // A base is only compared with the head, so a foreign one is merely stale (D29).
    const edit = { path: "src/App.tsx", content: "x", baseSnapshotId: snapshotId };
    expect((await bob.call("PUT", `${mine}/files`, edit)).status).toBe(409);
    expect((await bob.head(his.id)).id).toBe(baseSnapshotId);
  });
});

describe("another tenant's preview", () => {
  it("does not open with a cookie for one's own, or without any", async () => {
    const { origin } = hers.preview;
    for (const headers of [{}, { cookie: his.preview.cookie }, { cookie: `forge_preview=${bob.accessToken}` }]) {
      expect((await askPreview(`${origin}/src/secret.ts`, { headers })).status).toBe(401);
    }
    // Each opens its own.
    for (const { preview } of [hers, his]) {
      expect((await askPreview(`${preview.origin}/`, { headers: { cookie: preview.cookie } })).status).toBe(200);
    }
  });

  it("does not open with a ticket for one's own, and no ticket opens twice", async () => {
    const own = new URL(await bob.ticketUrl(his.id));
    const elsewhere = `${hers.preview.origin}${own.pathname}${own.search}`;
    const refused = await askPreview(elsewhere);
    expect(refused.status).toBe(401);
    expect(refused.headers["set-cookie"]).toBeUndefined();

    expect((await askPreview(own.href)).status).toBe(303); // it was good, for its own preview
    expect((await askPreview(own.href)).status).toBe(401);
    expect((await askPreview(hers.preview.ticketUrl)).status).toBe(401); // used in beforeAll
  });

  it("takes neither a ticket for a cookie, nor a cookie for a ticket", async () => {
    const ticket = new URL(await alice.ticketUrl(hers.id)).searchParams.get("ticket") ?? "";
    const { origin, cookie } = hers.preview;
    expect((await askPreview(`${origin}/`, { headers: { cookie: `forge_preview=${ticket}` } })).status).toBe(401);
    const token = cookie.slice(cookie.indexOf("=") + 1);
    expect((await askPreview(`${origin}/__forge/open?ticket=${token}`)).status).toBe(401);
  });

  it("refuses requests that another site makes with the user's cookie", async () => {
    const { origin, cookie } = hers.preview;
    const post = (from: string) =>
      askPreview(`${origin}/attack/headers`, { method: "POST", headers: { cookie, origin: from }, body: "x=1" });
    for (const from of [his.preview.origin, webOrigin, "https://evil.example", "null"]) {
      expect((await post(from)).status, from).toBe(403);
    }
    expect((await post(origin)).status).toBe(200);
  });

  it("never shows the preview cookie to the app, and lets the app plant none", async () => {
    const { origin, cookie } = hers.preview;
    const headers = { cookie: `mine=1; ${cookie}; theirs=2`, "x-forwarded-for": "203.0.113.9" };
    const answer = await askPreview(`${origin}/attack/headers`, { headers });
    const seen = JSON.parse(answer.body) as { headers: Record<string, string> };
    expect(seen.headers.cookie).toBe("mine=1; theirs=2");
    expect(JSON.stringify(seen)).not.toMatch(/forge_preview|eyJ|203\.0\.113\.9/);
    expect(answer.headers["set-cookie"]).toEqual(["mine=1; Path=/"]);
  });

  it("does not open from inside a sandbox either, although the proxy is on its network", async () => {
    // Here Alice's app is the attacker, and Bob's preview the target.
    const { host } = new URL(his.preview.origin);
    const answer = await attack(hers.preview, "ask", {
      host: hers.preview.proxyAddress, port: 3002, path: "/", headers: { host },
    });
    expect(answer).toMatchObject({ status: 401 });
  });
});
