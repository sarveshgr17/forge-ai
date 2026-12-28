import type { ProjectRole } from "@forge/shared";
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.ts";
import { registerProjectAccess } from "../../src/plugins/project-access.ts";
import { reply, scriptedModel } from "../ai/model.ts";
import { createSession } from "../deploy/helpers.ts";
import {
  type Actor,
  createActor,
  createProject,
  errorCode,
  headOf,
  type Method,
  setRole,
  testConfig,
  uniqueContent,
} from "../helpers.ts";

interface Target {
  projectId: string;
  headId: string;
  /** Another member, an EDITOR. */
  memberId: string;
  /** A deploy that has ended, so that its stream ends too. */
  jobId: string;
  /** Has an account but no membership. */
  invitee: Actor;
}

interface Row {
  method: Method;
  url: string;
  /** The least role that may use the route. */
  role: ProjectRole;
  success: number;
  body?: (target: Target) => object;
  query?: string;
}

const ROUTES: Row[] = [
  { method: "GET", url: "/api/projects/:projectId", role: "VIEWER", success: 200 },
  { method: "PATCH", url: "/api/projects/:projectId", role: "OWNER", success: 200, body: () => ({ name: "New" }) },
  { method: "DELETE", url: "/api/projects/:projectId", role: "OWNER", success: 204 },
  { method: "GET", url: "/api/projects/:projectId/members", role: "VIEWER", success: 200 },
  { method: "GET", url: "/api/projects/:projectId/download", role: "VIEWER", success: 200 },
  {
    method: "DELETE",
    url: "/api/projects/:projectId/files",
    role: "EDITOR",
    success: 200,
    body: ({ headId }) => ({ path: "src/App.tsx", baseSnapshotId: headId }),
  },
  {
    method: "POST",
    url: "/api/projects/:projectId/files/move",
    role: "EDITOR",
    success: 200,
    body: ({ headId }) => ({ path: "src/App.tsx", newPath: "src/Home.tsx", baseSnapshotId: headId }),
  },
  {
    method: "POST",
    url: "/api/projects/:projectId/members",
    role: "OWNER",
    success: 201,
    body: ({ invitee }) => ({ email: invitee.email, role: "VIEWER" }),
  },
  {
    method: "PATCH",
    url: "/api/projects/:projectId/members/:userId",
    role: "OWNER",
    success: 200,
    body: () => ({ role: "VIEWER" }),
  },
  { method: "DELETE", url: "/api/projects/:projectId/members/:userId", role: "OWNER", success: 204 },
  { method: "DELETE", url: "/api/projects/:projectId/members/me", role: "VIEWER", success: 204 },
  { method: "GET", url: "/api/projects/:projectId/files", role: "VIEWER", success: 200 },
  {
    method: "GET",
    url: "/api/projects/:projectId/files/content",
    role: "VIEWER",
    success: 200,
    query: "?path=package.json",
  },
  {
    method: "PUT",
    url: "/api/projects/:projectId/files",
    role: "EDITOR",
    success: 200,
    body: ({ headId }) => ({ path: "a.ts", content: uniqueContent(), baseSnapshotId: headId }),
  },
  { method: "GET", url: "/api/projects/:projectId/snapshots", role: "VIEWER", success: 200 },
  { method: "GET", url: "/api/projects/:projectId/snapshots/:snapshotId", role: "VIEWER", success: 200 },
  {
    method: "POST",
    url: "/api/projects/:projectId/snapshots/:snapshotId/restore",
    role: "EDITOR",
    success: 201,
    body: ({ headId }) => ({ baseSnapshotId: headId }),
  },
  { method: "GET", url: "/api/projects/:projectId/messages", role: "VIEWER", success: 200 },
  {
    method: "POST",
    url: "/api/projects/:projectId/chat/stream",
    role: "EDITOR",
    success: 200,
    body: () => ({ message: "Hi" }),
  },
  { method: "POST", url: "/api/projects/:projectId/deploy", role: "EDITOR", success: 202 },
  { method: "DELETE", url: "/api/projects/:projectId/deploy", role: "EDITOR", success: 204 },
  { method: "GET", url: "/api/projects/:projectId/deploy/:jobId/stream", role: "VIEWER", success: 200 },
  { method: "POST", url: "/api/projects/:projectId/preview-ticket", role: "VIEWER", success: 200 },
  { method: "GET", url: "/api/projects/:projectId/publish", role: "VIEWER", success: 200 },
  { method: "POST", url: "/api/projects/:projectId/publish", role: "OWNER", success: 202 },
  { method: "DELETE", url: "/api/projects/:projectId/publish", role: "OWNER", success: 204 },
  { method: "GET", url: "/api/projects/:projectId/publish/stream", role: "VIEWER", success: 200 },
  { method: "GET", url: "/api/projects/:projectId/data", role: "OWNER", success: 200, query: "?environment=PREVIEW" },
  { method: "GET", url: "/api/projects/:projectId/data/records", role: "OWNER", success: 200, query: "?environment=PREVIEW&collection=notes" },
  { method: "GET", url: "/api/projects/:projectId/data/users", role: "OWNER", success: 200, query: "?environment=PREVIEW" },
  { method: "DELETE", url: "/api/projects/:projectId/data/records/:recordId", role: "OWNER", success: 204 },
  { method: "DELETE", url: "/api/projects/:projectId/data/users/:appUserId", role: "OWNER", success: 204 },
  { method: "DELETE", url: "/api/projects/:projectId/data/collections/:collection", role: "OWNER", success: 204, query: "?environment=LIVE" },
];

const RANK = { VIEWER: 0, EDITOR: 1, OWNER: 2 };
const ROLES = ["OWNER", "EDITOR", "VIEWER"] as const;

let app: FastifyInstance;
let owner: Actor;
/** They take turns, because one user may own only so many projects. */
let creators: Actor[];
let created = 0;
let actors: Record<ProjectRole, Actor>;
let member: Actor;
let outsider: Actor;
let invitee: Actor;

beforeAll(async () => {
  app = await buildApp(testConfig, { model: scriptedModel(reply()) });
  await app.ready();
  const create = () => createActor(app);
  creators = await Promise.all([create(), create(), create()]);
  const [creator, OWNER, EDITOR, VIEWER, ...others] = await Promise.all([
    create(), create(), create(), create(), create(), create(), create(),
  ]);
  owner = creator;
  actors = { OWNER, EDITOR, VIEWER };
  [member, outsider, invitee] = others;
});
afterAll(() => app.close());

/** A fresh project, so that no request sees what another one changed. */
async function createTarget(): Promise<Target> {
  const { id: projectId, headSnapshotId: headId } = await createProject(creators[created++ % creators.length] ?? owner);
  await Promise.all([
    setRole(app, projectId, owner, "VIEWER"), // only looks
    ...ROLES.map((role) => setRole(app, projectId, actors[role], role)),
    setRole(app, projectId, member, "EDITOR"),
  ]);
  const { jobId } = await createSession(app, { projectId, userId: owner.userId, status: "FAILED" });
  await createSession(app, { projectId, userId: owner.userId, status: "READY" });
  return { projectId, headId, memberId: member.userId, jobId, invitee };
}

function send(actor: Actor, row: Row, target: Target): Promise<LightMyRequestResponse> {
  const url = row.url
    .replace(":projectId", target.projectId)
    .replace(":userId", target.memberId)
    .replace(":snapshotId", target.headId)
    .replace(":jobId", target.jobId)
    .replace(/:(?:recordId|appUserId)/, crypto.randomUUID())
    .replace(":collection", "notes");
  return actor.send(row.method, url + (row.query ?? ""), row.body?.(target));
}

describe.concurrent.each(ROUTES)("$method $url", (row) => {
  it.each(ROLES)(`%s (needs ${row.role})`, async (role) => {
    const target = await createTarget();
    const response = await send(actors[role], row, target);
    if (RANK[role] >= RANK[row.role]) {
      expect(response.statusCode, response.body).toBe(row.success);
    } else {
      expect(response.statusCode).toBe(403);
      expect(errorCode(response)).toBe("FORBIDDEN");
      expect(await headOf(owner, target.projectId)).toMatchObject({ id: target.headId });
    }
  });

  it("a non-member gets the same 404 as for a project that does not exist", async () => {
    const target = await createTarget();
    const response = await send(outsider, row, target);
    expect(response.statusCode).toBe(404);
    const absent = await send(outsider, row, { ...target, projectId: crypto.randomUUID() });
    expect(absent.statusCode).toBe(404);
    expect(response.body).toBe(absent.body);
  });

  it("a signed-out request gets 401", async () => {
    const response = await app.inject({ method: row.method, url: row.url });
    expect(response.statusCode).toBe(401);
  });
});

it("the table above lists every project route with the role it declares", () => {
  const declared = app.projectRoutes
    .filter(({ method, role }) => role !== null && method !== "HEAD")
    .map(({ method, url, role }) => `${method} ${url} ${String(role)}`);
  expect(declared.sort()).toEqual(ROUTES.map((r) => `${r.method} ${r.url} ${r.role}`).sort());
});

it("a malformed project ID is 404, not an error from the database", async () => {
  expect((await owner.send("GET", "/api/projects/not-a-uuid")).statusCode).toBe(404);
});

it("the project list and creation need a signed-in user", async () => {
  expect((await app.inject("/api/projects")).statusCode).toBe(401);
  const create = await app.inject({ method: "POST", url: "/api/projects", payload: { name: "x" } });
  expect(create.statusCode).toBe(401);
});

describe("a route that does not say who may use it", () => {
  const start = () => {
    const bare = Fastify();
    registerProjectAccess(bare);
    return bare;
  };
  const handler = () => ({});

  it("cannot be registered", () => {
    expect(() => start().get("/api/projects/:projectId/oops", handler)).toThrow(/projectRole/);
    expect(() => start().get("/api/projects/oops", handler)).toThrow(/projectRole/);
  });

  it("cannot opt out of a role when it names a project", () => {
    expect(() =>
      start().get("/api/projects/:projectId/oops", { config: { projectRole: null } }, handler),
    ).toThrow(/projectRole/);
  });

  it("cannot name the project by another parameter", () => {
    expect(() =>
      start().get("/api/projects/:id/oops", { config: { projectRole: "VIEWER" } }, handler),
    ).toThrow(/:projectId/);
  });
});
