import { publishStateSchema } from "@forge/shared";
import { expect, it } from "vitest";
import { createSiteName } from "../../src/modules/projects/publications.ts";
import { type Actor, headOf, INTERNAL_TOKEN, type Method, PREVIEW_API_TOKEN } from "../helpers.ts";
import { startWithProject } from "../deploy/helpers.ts";

const RUNNER = { authorization: `Bearer ${INTERNAL_TOKEN}` };

async function start() {
  const world = await startWithProject();
  const { app, internal, ada, project } = world;
  const url = `/api/projects/${project.id}/publish`;
  const state = async () => publishStateSchema.parse((await ada.send("GET", url)).json());
  const call = (method: Method, path: string, body?: object | Buffer, type = "application/json") =>
    internal.inject({
      method,
      url: `/internal${path}`,
      headers: { ...RUNNER, ...(body && { "content-type": type }) },
      ...(body && { payload: body }),
    });
  /** Starts a build, and returns its ID. */
  const publish = async (actor: Actor = ada) => {
    const response = await actor.send("POST", url);
    expect(response.statusCode, response.body).toBe(202);
    return (await app.prisma.publication.findFirstOrThrow({ where: { projectId: project.id }, orderBy: { id: "desc" } })).id;
  };
  const addFile = (id: string, path: string, content: string) =>
    call("POST", `/publications/${id}/files?path=${encodeURIComponent(path)}`, Buffer.from(content), "application/octet-stream");
  const finish = (id: string, result: object = { status: "built" }) => call("POST", `/publications/${id}/result`, result);
  /** A whole build, by a runner that does as it should. */
  const goLive = async (page = "<h1>one</h1>") => {
    const id = await publish();
    await call("GET", `/publications/${id}/files`);
    expect((await addFile(id, "index.html", page)).statusCode).toBe(204);
    expect((await addFile(id, "assets/index-Ab12_-cd.js", "code")).statusCode).toBe(204);
    expect((await finish(id)).statusCode).toBe(204);
    const { live } = await state();
    const name = new URL(live?.url ?? "").hostname.split(".")[0] ?? "";
    return { id, name };
  };
  const visit = (name: string, path = "/", headers: Record<string, string> = {}) =>
    internal.inject({
      url: `/internal/sites/${name}/files?path=${encodeURIComponent(path)}`,
      headers: { authorization: `Bearer ${PREVIEW_API_TOKEN}`, ...headers },
    });
  return { ...world, url, state, call, publish, addFile, finish, goLive, visit };
}

it("publishes the current version at an address that anybody can open", async () => {
  const { state, publish, call, addFile, finish, visit } = await start();
  expect(await state()).toEqual({ live: null, latest: null });
  const id = await publish();
  expect((await state()).latest).toEqual({ status: "QUEUED", version: 1, error: null });
  const files = (await call("GET", `/publications/${id}/files`)).json<{ files: { path: string }[] }>().files;
  expect(files.map(({ path }) => path)).toContain("package.json");
  expect((await state()).latest?.status).toBe("BUILDING");
  await addFile(id, "index.html", "<h1>Hi</h1>");
  expect((await state()).live).toBeNull();
  await finish(id);
  const { live, latest } = await state();
  expect(live).toMatchObject({ version: 1, url: expect.stringMatching(/^https:\/\/demo-\w{6}\.apps\.forge\.test$/) as string });
  expect(latest?.status).toBe("READY");
  const page = await visit(new URL(live?.url ?? "").hostname.split(".")[0] ?? "");
  expect(page.statusCode).toBe(200);
  expect(page.body).toBe("<h1>Hi</h1>");
  expect(page.headers).toMatchObject({ "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
});

it("serves the app's page for its own addresses, but not for files that are missing", async () => {
  const { goLive, visit } = await start();
  const { name } = await goLive();
  expect((await visit(name, "/settings/profile")).body).toBe("<h1>one</h1>");
  expect((await visit(name, "/missing.js")).statusCode).toBe(404);
  expect((await visit(name, "/../secret")).statusCode).toBe(404);
  expect((await visit("nobody-abc123")).statusCode).toBe(404);
  const script = await visit(name, "/assets/index-Ab12_-cd.js");
  expect(script.headers["cache-control"]).toContain("immutable");
  const again = await visit(name, "/", { "if-none-match": String((await visit(name)).headers.etag) });
  expect(again.statusCode).toBe(304);
});

it("keeps the address, and the old version until the new one is ready", async () => {
  const { goLive, visit, publish, addFile, finish, state, app, project } = await start();
  const { name } = await goLive();
  const second = await publish();
  await addFile(second, "index.html", "<h1>two</h1>");
  expect((await visit(name)).body).toBe("<h1>one</h1>");
  await finish(second);
  expect((await visit(name)).body).toBe("<h1>two</h1>");
  expect((await state()).live?.url).toContain(name);
  expect(await app.prisma.publication.count({ where: { projectId: project.id } })).toBe(1);
});

it("says why a build failed, and leaves what was live", async () => {
  const { goLive, visit, publish, finish, state } = await start();
  const { name } = await goLive();
  await finish(await publish(), { status: "failed", output: "error \u0000 TS1" });
  expect((await state()).latest).toMatchObject({ status: "FAILED", error: "error  TS1" });
  expect((await visit(name)).statusCode).toBe(200);
  await finish(await publish(), { status: "skipped" });
  expect((await state()).latest?.error).toContain("Try again");
  await finish(await publish());
  expect((await state()).latest?.error).toContain("index.html");
});

it("builds one at a time", async () => {
  const { ada, url, publish, app, project } = await start();
  await publish();
  const answers = await Promise.all([ada.send("POST", url), ada.send("POST", url)]);
  expect(answers.map(({ statusCode }) => statusCode)).toEqual([202, 202]);
  expect(await app.prisma.publication.count({ where: { projectId: project.id } })).toBe(1);
});

it("does not wait for a runner that died", async () => {
  const { publish, state, app, addFile, call } = await start();
  const id = await publish();
  await app.prisma.publication.update({ where: { id }, data: { createdAt: new Date(Date.now() - 11 * 60_000) } });
  expect((await state()).latest?.status).toBe("FAILED");
  const over = async (ids: string[]) =>
    (await call("POST", "/sandboxes/reconcile", { sessionIds: ids })).json<{ over: string[] }>().over;
  expect(await over([id])).toEqual([id]);
  const next = await publish();
  expect(next).not.toBe(id);
  expect(await over([id, next])).toEqual([id]);
  expect((await addFile(id, "index.html", "late")).statusCode).toBe(404);
});

it("measures the publish timeout from build start, not queue creation", async () => {
  const { publish, state, app, call } = await start();
  const id = await publish();
  await call("GET", `/publications/${id}/files`);
  await app.prisma.publication.update({ where: { id }, data: { createdAt: new Date(Date.now() - 11 * 60_000) } });
  expect((await state()).latest?.status).toBe("BUILDING");
  const over = (await call("POST", "/sandboxes/reconcile", { sessionIds: [id] })).json<{ over: string[] }>().over;
  expect(over).toEqual([]);
});

it("takes the app offline, and brings it back at the same address", async () => {
  const { ada, url, goLive, visit, state } = await start();
  const { name } = await goLive();
  expect((await ada.send("DELETE", url)).statusCode).toBe(204);
  expect(await state()).toEqual({ live: null, latest: null });
  expect((await visit(name)).statusCode).toBe(404);
  expect((await goLive()).name).toBe(name);
});

it("goes away with the project", async () => {
  const { ada, project, goLive, visit } = await start();
  const { name } = await goLive();
  expect((await ada.send("DELETE", `/api/projects/${project.id}`)).statusCode).toBe(204);
  expect((await visit(name)).statusCode).toBe(404);
});

it("shows changes to anybody who follows, and ends when it is over", async () => {
  const { ada, url, publish, finish } = await start();
  const id = await publish();
  const stream = ada.send("GET", `${url}/stream`);
  await finish(id, { status: "failed", output: "broken" });
  const { body } = await stream;
  expect(body).toContain("event: publish");
  expect(body).toContain("broken");
});

it("is only for the right callers", async () => {
  const { app, internal, publish, goLive, ada, project } = await start();
  const { name } = await goLive();
  const id = await publish();
  const asProxy = { authorization: `Bearer ${PREVIEW_API_TOKEN}` };
  expect((await internal.inject({ url: `/internal/publications/${id}/files`, headers: asProxy })).statusCode).not.toBe(200);
  expect((await internal.inject({ url: `/internal/sites/${name}/files`, headers: RUNNER })).statusCode).not.toBe(200);
  expect((await internal.inject({ url: `/internal/sites/${name}/files` })).statusCode).toBe(401);
  expect((await app.inject({ url: `/internal/sites/${name}/files`, headers: asProxy })).statusCode).toBe(404);
  expect((await headOf(ada, project.id)).version).toBe(1);
});

it.each([
  ["My Café App!", /^my-cafe-app-[a-z2-9]{6}$/],
  ["日本語", /^app-[a-z2-9]{6}$/],
  ["x".repeat(100), /^x{40}-[a-z2-9]{6}$/],
])("makes an address from %j", (name, expected) => {
  expect(createSiteName(name)).toMatch(expected);
});
