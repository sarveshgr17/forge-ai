import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { INTERNAL_TOKEN, PREVIEW_API_TOKEN } from "../helpers.ts";
import { createSession, startWithProject } from "./helpers.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

async function start(options: Partial<Parameters<typeof createSession>[1]> = {}) {
  const api = await startWithProject();
  const { app, ada, project, internal } = api;
  const row = { projectId: project.id, userId: ada.userId, status: "READY", ...options } as const;
  const sandbox = await createSession(app, row);
  const send = (path: string, token: string) =>
    internal.inject({
      method: "POST",
      url: `/internal/sandboxes/${path}`,
      headers: { authorization: `Bearer ${token}` },
    });
  return {
    ...api,
    sandbox,
    send,
    touch: (id = sandbox.id) => send(`${id}/activity`, PREVIEW_API_TOKEN),
  };
}

it("preview traffic extends the idle time to 30 minutes from now", async () => {
  const { touch, session, sandbox } = await start();
  expect((await touch()).statusCode).toBe(204);
  const { expiresAt, lastActiveAt } = await session(sandbox.id);
  expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * MINUTE);
  expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 30 * MINUTE);
  expect(lastActiveAt.getTime()).toBeGreaterThan(sandbox.lastActiveAt.getTime());
});

it("but never past 4 hours after the sandbox was created", async () => {
  const createdAt = new Date(Date.now() - 4 * HOUR + 10 * MINUTE);
  const { touch, session, sandbox } = await start({ createdAt });
  await touch();
  await touch();
  const { expiresAt } = await session(sandbox.id);
  expect(expiresAt.getTime()).toBe(createdAt.getTime() + 4 * HOUR);
});

it("does not bring back a session that is over", async () => {
  const { touch, session, sandbox } = await start({ status: "EXPIRED" });
  expect((await touch()).statusCode).toBe(404);
  expect(await session(sandbox.id)).toMatchObject({ status: "EXPIRED", expiresAt: sandbox.expiresAt });
  expect((await touch(randomUUID())).statusCode).toBe(404);
  expect((await touch("nope")).statusCode).toBe(404);
});

it("the proxy's token opens nothing else, and the runner's does not report activity", async () => {
  const { app, internal, send, sandbox } = await start();
  const headers = { authorization: `Bearer ${PREVIEW_API_TOKEN}` };
  for (const path of ["files", "changes"]) {
    const url = `/internal/sandboxes/${sandbox.id}/${path}`;
    expect((await internal.inject({ method: "GET", url, headers })).statusCode).toBe(401);
  }
  for (const path of ["status", "synced", "expire"]) {
    expect((await send(`${sandbox.id}/${path}`, PREVIEW_API_TOKEN)).statusCode).toBe(401);
  }
  expect((await send("reconcile", PREVIEW_API_TOKEN)).statusCode).toBe(401);
  expect((await send(`${sandbox.id}/activity`, INTERNAL_TOKEN)).statusCode).toBe(401);
  const url = `/internal/sandboxes/${sandbox.id}/activity`;
  expect((await app.inject({ method: "POST", url, headers })).statusCode).toBe(404);
});
