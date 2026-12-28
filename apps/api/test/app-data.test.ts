import { APP_SESSION_HEADER, type AppRecordInfo, type Collections, dataOverviewSchema } from "@forge/shared";
import { expect, it } from "vitest";
import { MAX_RECORDS } from "../src/modules/app-data/service.ts";
import { startWithProject } from "./deploy/helpers.ts";
import { errorCode, headOf, type Method, PASSWORD, PREVIEW_API_TOKEN, setRole, createActor, uniqueEmail } from "./helpers.ts";

const COLLECTIONS: Collections = {
  notes: { access: "private" },
  posts: { access: "shared" },
  board: { access: "team" },
  news: { access: "public" },
  contact: { access: "inbox" },
};

/** An app with a preview, and with a published version of the same files. */
async function start(collections: unknown = COLLECTIONS) {
  const world = await startWithProject();
  const { app, internal, ada, project } = world;
  const { id: baseSnapshotId } = await headOf(ada, project.id);
  const saved = await ada.send("PUT", `/api/projects/${project.id}/files`, {
    path: "forge.data.json", content: JSON.stringify({ collections }), baseSnapshotId,
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const { id: snapshotId } = await headOf(ada, project.id);
  const live = await app.prisma.publication.create({
    data: { projectId: project.id, snapshotId, status: "READY", endedAt: new Date() },
  });
  const suffix = crypto.randomUUID().slice(0, 8);
  const names = { preview: suffix.repeat(3), live: `demo-${suffix}` };
  await app.prisma.project.update({
    where: { id: project.id },
    data: { previewSlug: names.preview, siteName: names.live, livePublicationId: live.id },
  });
  const call = (
    method: Method,
    path: string,
    { body, token, environment = "preview" }: { body?: object; token?: string | undefined; environment?: "preview" | "live" } = {},
  ) =>
    internal.inject({
      method,
      url: `/internal/apps/${environment}/${names[environment]}/${path}`,
      headers: { authorization: `Bearer ${PREVIEW_API_TOKEN}`, ...(token !== undefined && { [APP_SESSION_HEADER]: token }) },
      ...(body && { payload: body }),
    });
  const signUp = async (name: string, environment: "preview" | "live" = "preview") => {
    const email = uniqueEmail();
    const response = await call("POST", "auth/sign-up", { body: { email, name, password: PASSWORD }, environment });
    expect(response.statusCode, response.body).toBe(201);
    return { email, token: String(response.headers[APP_SESSION_HEADER]) };
  };
  const add = async (collection: string, token: string | undefined, data: object = { text: "hi" }) => {
    const response = await call("POST", `data/${collection}`, { body: { data }, token });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<AppRecordInfo>();
  };
  const list = async (collection: string, token?: string) =>
    (await call("GET", `data/${collection}`, { token })).json<AppRecordInfo[]>();
  return { ...world, call, signUp, add, list };
}

it("signs people up, in and out", async () => {
  const { call, signUp } = await start();
  const { email, token } = await signUp("Bob");
  const me = async (value?: string) => (await call("GET", "auth/me", { token: value })).json<{ user: unknown }>().user;
  expect(await me(token)).toMatchObject({ email, name: "Bob" });
  expect(await me()).toBeNull();
  expect(await me("nonsense")).toBeNull();
  const signedIn = await call("POST", "auth/sign-in", { body: { email: email.toUpperCase(), password: PASSWORD } });
  expect(signedIn.statusCode).toBe(200);
  expect(signedIn.body).not.toMatch(/password|token/i);
  const wrong = await call("POST", "auth/sign-in", { body: { email, password: "wrong password" } });
  expect(errorCode(wrong)).toBe("INVALID_CREDENTIALS");
  const nobody = await call("POST", "auth/sign-in", { body: { email: uniqueEmail(), password: PASSWORD } });
  expect(nobody.body).toBe(wrong.body);
  expect(errorCode(await call("POST", "auth/sign-up", { body: { email, password: PASSWORD } }))).toBe("EMAIL_TAKEN");
  const out = await call("POST", "auth/sign-out", { token });
  expect(out.headers[APP_SESSION_HEADER]).toBe("");
  expect(await me(token)).toBeNull();
});

it("keeps app users apart from Forge accounts, other apps, and the published app", async () => {
  const { call, signUp, ada, app } = await start();
  const { email, token } = await signUp("Bob");
  const other = await start();
  expect((await other.call("GET", "auth/me", { token })).json()).toEqual({ user: null });
  expect((await call("GET", "auth/me", { token, environment: "live" })).json()).toEqual({ user: null });
  const body = { email, password: PASSWORD };
  expect((await call("POST", "auth/sign-in", { body, environment: "live" })).statusCode).toBe(401);
  expect((await call("POST", "auth/sign-in", { body: { email: ada.email, password: PASSWORD } })).statusCode).toBe(401);
  expect(await app.prisma.user.findUnique({ where: { email } })).toBeNull();
});

it("shows and changes only what each kind of collection allows", async () => {
  const { call, signUp, add, list } = await start();
  const [bob, eve] = await Promise.all([signUp("Bob"), signUp("Eve")]);
  // read by Eve, read signed out, changed by Eve
  const rules = {
    notes: [0, 401, 404],
    posts: [1, 401, 403],
    board: [1, 401, 200],
    news: [1, 200, 403],
  } as const;
  for (const [name, [seen, signedOut, changed]] of Object.entries(rules)) {
    const { id } = await add(name, bob.token);
    expect(await list(name, eve.token), name).toHaveLength(seen);
    expect((await list(name, bob.token))[0], name).toMatchObject({ id, isMine: true, ownerName: "Bob" });
    expect((await call("GET", `data/${name}`)).statusCode, name).toBe(signedOut);
    expect((await call("POST", `data/${name}`, { body: { data: {} } })).statusCode, name).toBe(401);
    const change = await call("PATCH", `data/${name}/${id}`, { token: eve.token, body: { data: { text: "x" } } });
    expect(change.statusCode, name).toBe(changed);
    const removed = await call("DELETE", `data/${name}/${id}`, { token: eve.token });
    expect(removed.statusCode, name).toBe(changed === 200 ? 204 : changed);
  }
});

it("lets anybody write to an inbox, and nobody in the app read it", async () => {
  const { call, signUp, add } = await start();
  const { id } = await add("contact", undefined);
  const { token } = await signUp("Bob");
  expect((await call("GET", "data/contact", { token })).statusCode).toBe(403);
  expect((await call("DELETE", `data/contact/${id}`, { token })).statusCode).toBe(403);
});

it("changes only the given fields, and pages from the newest", async () => {
  const { call, signUp, add, list } = await start();
  const { token } = await signUp("Bob");
  const first = await add("notes", token, { a: 1, b: 2 });
  await add("notes", token, { a: 3 });
  const changed = await call("PATCH", `data/notes/${first.id}`, { token, body: { data: { b: null, c: "👋" } } });
  expect(changed.json()).toMatchObject({ data: { a: 1, b: null, c: "👋" } });
  const [newest] = await list("notes", token);
  const page = await call("GET", `data/notes?limit=1&before=${newest?.id ?? ""}`, { token });
  expect(page.json<AppRecordInfo[]>().map(({ id }) => id)).toEqual([first.id]);
});

it("refuses collections that the app does not declare", async () => {
  const { call, signUp } = await start();
  const { token } = await signUp("Bob");
  for (const name of ["secrets", "constructor", "__proto__"]) {
    expect((await call("POST", `data/${name}`, { token, body: { data: {} } })).statusCode).toBe(404);
  }
  expect((await call("DELETE", "data/notes/not-an-id", { token })).statusCode).toBe(404);
});

it("refuses data that is too large, or that cannot be stored", async () => {
  const { call, signUp, app, project } = await start();
  const { token } = await signUp("Bob");
  const add = (data: object) => call("POST", "data/notes", { token, body: { data } });
  expect(errorCode(await add({ text: "x".repeat(65 * 1024) }))).toBe("LIMIT_REACHED");
  expect((await add({ text: "a\u0000b" })).statusCode).toBe(400);
  expect((await add({ text: "\ud800" })).statusCode).toBe(400);
  await app.prisma.appRecord.createMany({
    data: Array.from({ length: MAX_RECORDS }, () => ({
      projectId: project.id, environment: "PREVIEW" as const, collection: "notes", data: {}, sizeBytes: 2,
    })),
  });
  const full = await add({ text: "one more" });
  expect(errorCode(full)).toBe("LIMIT_REACHED");
});

it("slows down guessing of passwords", async () => {
  const { call } = await start();
  const body = { email: uniqueEmail(), password: "guess guess" };
  const codes: number[] = [];
  // Twice the limit, because the minute can change in between.
  for (let index = 0; index < 21; index++) codes.push((await call("POST", "auth/sign-in", { body })).statusCode);
  expect(codes[0]).toBe(401);
  expect(codes).toContain(429);
});

it("says what is wrong if the app has no database, or a broken file", async () => {
  const { call } = await start({ "Bad Name": { access: "private" } });
  expect((await call("GET", "auth/me")).body).toContain("forge.data.json is not valid");
  const plain = await startWithProject();
  await plain.app.prisma.project.update({ where: { id: plain.project.id }, data: { previewSlug: "p".repeat(12) + crypto.randomUUID().slice(0, 8) } });
  const { previewSlug } = await plain.app.prisma.project.findUniqueOrThrow({ where: { id: plain.project.id } });
  const response = await plain.internal.inject({
    url: `/internal/apps/preview/${previewSlug ?? ""}/auth/me`,
    headers: { authorization: `Bearer ${PREVIEW_API_TOKEN}` },
  });
  expect(response.statusCode).toBe(404);
  expect(response.body).toContain("no database");
});

it("shows the owner all data, and lets them delete it", async () => {
  const { ada, project, signUp, add, app } = await start();
  const bob = await signUp("Bob");
  const { id } = await add("notes", bob.token);
  await add("contact", undefined);
  const url = `/api/projects/${project.id}/data`;
  const overview = async () => dataOverviewSchema.parse((await ada.send("GET", `${url}?environment=PREVIEW`)).json());
  const before = await overview();
  expect(before).toMatchObject({ isEnabled: true, users: 1 });
  expect(before.collections).toContainEqual({ name: "notes", access: "private", count: 1 });
  const records = await ada.send("GET", `${url}/records?environment=PREVIEW&collection=notes`);
  expect(records.json()).toMatchObject([{ id, ownerEmail: bob.email, data: { text: "hi" } }]);
  expect((await ada.send("GET", `${url}/records?environment=LIVE&collection=notes`)).json()).toEqual([]);
  const users = (await ada.send("GET", `${url}/users?environment=PREVIEW`)).json<{ id: string }[]>();
  expect(JSON.stringify(users)).not.toMatch(/password/i);
  await ada.send("DELETE", `${url}/collections/contact?environment=PREVIEW`);
  await ada.send("DELETE", `${url}/users/${users[0]?.id ?? ""}`);
  expect(await overview()).toMatchObject({ users: 0, usedBytes: 0 });
  await add("contact", undefined);
  await ada.send("DELETE", `/api/projects/${project.id}`);
  expect(await app.prisma.appRecord.count({ where: { projectId: project.id } })).toBe(0);
});

it("does not let the owner of one project delete another's data", async () => {
  const mine = await start();
  const other = await start();
  const { id } = await other.add("contact", undefined);
  const editor = await createActor(other.app);
  await setRole(other.app, other.project.id, editor, "EDITOR");
  await mine.ada.send("DELETE", `/api/projects/${mine.project.id}/data/records/${id}`);
  expect((await editor.send("GET", `/api/projects/${other.project.id}/data?environment=PREVIEW`)).statusCode).toBe(403);
  expect(await other.app.prisma.appRecord.count({ where: { id } })).toBe(1);
});
