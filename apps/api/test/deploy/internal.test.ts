import { randomUUID } from "node:crypto";
import {
  expireResultSchema,
  reconcileResultSchema,
  reportStatusResultSchema,
  type SandboxFiles,
  sandboxFilesSchema,
} from "@forge/shared";
import { describe, expect, it } from "vitest";
import { createProject, errorCode, headOf, uniqueContent } from "../helpers.ts";
import { createSession, startWithProject } from "./helpers.ts";

const MINUTE = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

const ROUTES = [
  ["POST", "/internal/sandboxes/:sessionId/status"],
  ["GET", "/internal/sandboxes/:sessionId/files"],
  ["GET", "/internal/sandboxes/:sessionId/changes"],
  ["POST", "/internal/sandboxes/:sessionId/synced"],
  ["POST", "/internal/sandboxes/:sessionId/expire"],
  ["POST", "/internal/sandboxes/reconcile"],
  ["POST", "/internal/sandboxes/:sessionId/activity"],
  ["GET", "/internal/checks/:checkId/files"],
  ["POST", "/internal/checks/:checkId/result"],
] as const;

describe("the internal listener", () => {
  it("has exactly the routes above, and none of them is on the public port", async () => {
    const { app, internal, call } = await startWithProject();
    for (const [method, route] of ROUTES) {
      expect(internal.hasRoute({ method, url: route }), route).toBe(true);
      const url = route.replace(/:\w+/, randomUUID());
      const response = await app.inject({ method, url, ...(method === "POST" && { payload: {} }) });
      expect(response.statusCode, route).toBe(404);
    }
    expect((await call("GET", "/nope")).statusCode).toBe(404);
  });

  it("answers 401 without the right token, for unknown routes too", async () => {
    const { internal, ada, project, deploy, session } = await startWithProject();
    const { id } = await deploy(ada, project.id);
    const wrong = [undefined, "Bearer wrong", `Bearer ${"x".repeat(35)}`, ada.authorization];
    for (const authorization of wrong) {
      for (const url of [`/internal/sandboxes/${id}/status`, "/nope"]) {
        const response = await internal.inject({
          method: "POST",
          url,
          payload: { status: "PROVISIONING" },
          headers: authorization === undefined ? {} : { authorization },
        });
        expect(response.statusCode).toBe(401);
      }
    }
    expect(await session(id)).toMatchObject({ status: "QUEUED" });
  });

  it("refuses traversal before it looks at the token", async () => {
    const { internal } = await startWithProject();
    const response = await internal.inject({ method: "GET", url: "/internal/sandboxes%0e" });
    expect(response.statusCode).toBe(400);
    expect(errorCode(response)).toBe("INVALID_PATH");
  });

  it("closes together with the public one", async () => {
    const { app, internal } = await startWithProject();
    await internal.listen({ port: 0, host: "127.0.0.1" });
    await app.close();
    expect(internal.server.listening).toBe(false);
  });
});

describe("reporting a status", () => {
  it("ignores a delayed READY for a previous job on a reused session", async () => {
    const { ada, project, deploy, call, report, session } = await startWithProject();
    const { id, jobId } = await deploy(ada, project.id);
    await report(id, { status: "READY" });
    await deploy(ada, project.id);
    await report(id, { status: "SYNCING" });
    const response = await call("POST", `/${id}/status`, { status: "READY", jobId });
    expect(response.json()).toEqual({ accepted: false, status: "SYNCING" });
    expect((await session(id)).status).toBe("SYNCING");
  });

  it("moves the session along, and starts the idle time when it is ready", async () => {
    const { ada, project, deploy, report, session, app } = await startWithProject();
    const { id } = await deploy(ada, project.id);
    const response = await report(id, { status: "SYNCING", providerRef: "container-1" });
    expect(response.json()).toEqual({ accepted: true, status: "SYNCING" });
    expect(await session(id)).toMatchObject({ status: "SYNCING", providerRef: "container-1" });

    await app.prisma.sandboxSession.update({ where: { id }, data: { expiresAt: ago(-MINUTE) } });
    await report(id, { status: "READY" });
    const ready = await session(id);
    expect(ready).toMatchObject({ status: "READY", endedAt: null, providerRef: "container-1" });
    expect(ready.readyAt).not.toBeNull();
    expect(ready.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * MINUTE);
  });

  it("does not bring back a session that is over, or restart one that is ready", async () => {
    const { ada, project, app, report, session } = await startWithProject();
    for (const status of ["STOPPED", "EXPIRED", "FAILED", "READY"] as const) {
      const row = { projectId: project.id, userId: ada.userId, status };
      const { id } = await createSession(app, row);
      const response = await report(id, { status: "PROVISIONING" });
      expect(reportStatusResultSchema.parse(response.json())).toEqual({ accepted: false, status });
      expect(await session(id)).toMatchObject({ status });
    }
    const unknown = await report(randomUUID(), { status: "READY" });
    expect(unknown.json()).toEqual({ accepted: false, status: "STOPPED" });
  });

  it("refuses a status that only the API may set", async () => {
    const { ada, project, deploy, call } = await startWithProject();
    const { id } = await deploy(ada, project.id);
    expect((await call("POST", `/${id}/status`, { status: "EXPIRED" })).statusCode).toBe(400);
    expect((await call("POST", "/not-a-uuid/status", { status: "READY" })).statusCode).toBe(404);
  });
});

describe("the files of a sandbox", () => {
  it("are the deployed snapshot, with URLs that only read, briefly, one blob each", async () => {
    const { ada, project, deploy, call } = await startWithProject();
    const { id } = await deploy(ada, project.id);
    const response = await call("GET", `/${id}/files`);
    const { snapshotId, files, deleted }: SandboxFiles = sandboxFilesSchema.parse(response.json());
    const head = await headOf(ada, project.id);
    expect(snapshotId).toBe(head.id);
    expect(deleted).toEqual([]);
    const entries = files.map(({ path, sha256, sizeBytes }) => ({ path, sha256, sizeBytes }));
    expect(entries).toEqual(head.files);

    const [one, two] = files;
    if (!one || !two) throw new Error("The template has several files");
    expect((await fetch(one.url)).status).toBe(200);
    const signed = new URL(one.url);
    expect(Number(signed.searchParams.get("X-Amz-Expires"))).toBeLessThanOrEqual(300);
    for (const method of ["PUT", "DELETE"]) {
      const refused = await fetch(one.url, { method, ...(method === "PUT" && { body: "x" }) });
      expect(refused.ok).toBe(false);
    }
    expect((await fetch(one.url)).status).toBe(200);
    signed.pathname = new URL(two.url).pathname;
    expect((await fetch(signed)).status).toBe(403);
  });

  it("are not given for a session that is over or unknown", async () => {
    const { app, ada, project, call } = await startWithProject();
    const row = { projectId: project.id, userId: ada.userId, status: "STOPPED" } as const;
    const { id } = await createSession(app, row);
    for (const sessionId of [id, randomUUID(), "nope"]) {
      expect((await call("GET", `/${sessionId}/files`)).statusCode).toBe(404);
      expect((await call("GET", `/${sessionId}/changes`)).statusCode).toBe(404);
    }
  });

  it("changes are the difference between the last synced snapshot and the head", async () => {
    const { app, ada, project, call } = await startWithProject();
    const row = { projectId: project.id, userId: ada.userId, status: "READY" } as const;
    const { id } = await createSession(app, row);
    const changes = async () =>
      sandboxFilesSchema.parse((await call("GET", `/${id}/changes`)).json());
    const v1 = project.headSnapshotId;
    expect(await changes()).toEqual({ snapshotId: v1, files: [], deleted: [] });

    const save = async (path: string, base: string) => {
      const body = { path, content: uniqueContent(), baseSnapshotId: base };
      await ada.send("PUT", `/api/projects/${project.id}/files`, body);
      return (await headOf(ada, project.id)).id;
    };
    const v3 = await save("src/App.tsx", await save("src/new.ts", v1));
    const pending = await changes();
    expect(pending.snapshotId).toBe(v3);
    expect(pending.files.map((file) => file.path).sort()).toEqual(["src/App.tsx", "src/new.ts"]);

    expect((await call("POST", `/${id}/synced`, { snapshotId: v3 })).statusCode).toBe(204);
    expect(await changes()).toEqual({ snapshotId: v3, files: [], deleted: [] });

    const url = `/api/projects/${project.id}/snapshots/${v1}/restore`;
    await ada.send("POST", url, { baseSnapshotId: v3 });
    expect((await changes()).deleted).toEqual(["src/new.ts"]);
  });

  it("a snapshot of another project cannot be reported as synced", async () => {
    const { app, ada, project, call, session } = await startWithProject();
    const other = await createProject(ada);
    const row = { projectId: project.id, userId: ada.userId, status: "READY" } as const;
    const { id } = await createSession(app, row);
    await call("POST", `/${id}/synced`, { snapshotId: other.headSnapshotId });
    expect(await session(id)).toMatchObject({ snapshotId: project.headSnapshotId });
  });
});

describe("expiry", () => {
  it("ends a session whose time is up, and says when to come back for one whose is not", async () => {
    const { app, ada, project, call, session } = await startWithProject();
    const row = { projectId: project.id, userId: ada.userId, status: "READY" } as const;
    const { id, expiresAt } = await createSession(app, row);
    const expire = async (sessionId: string) =>
      expireResultSchema.parse((await call("POST", `/${sessionId}/expire`)).json());

    expect(await expire(id)).toEqual({ over: false, expiresAt: expiresAt.toISOString() });
    await app.prisma.sandboxSession.update({ where: { id }, data: { expiresAt: ago(1) } });
    expect(await expire(id)).toEqual({ over: true });
    expect(await session(id)).toMatchObject({ status: "EXPIRED" });
    expect(await expire(id)).toEqual({ over: true });
    expect(await expire(randomUUID())).toEqual({ over: true });
  });

  it("reconciling ends overdue sessions, and names the sandboxes that should not exist", async () => {
    const { app, ada, project, call, session } = await startWithProject();
    const other = await createProject(ada);
    const owner = { userId: ada.userId, status: "READY" } as const;
    const live = await createSession(app, { ...owner, projectId: project.id });
    const overdue = await createSession(app, { ...owner, projectId: other.id, expiresAt: ago(1) });
    const stopped = await createSession(app, { ...owner, projectId: other.id, status: "STOPPED" });
    const unknown = randomUUID();
    const sessionIds = [live.id, overdue.id, stopped.id, unknown];
    const response = await call("POST", "/reconcile", { sessionIds });
    const { over } = reconcileResultSchema.parse(response.json());
    expect(over.sort()).toEqual([overdue.id, stopped.id, unknown].sort());
    expect(await session(overdue.id)).toMatchObject({ status: "EXPIRED" });
    expect(await session(live.id)).toMatchObject({ status: "READY" });
  });
});
