import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { SandboxStatus } from "@forge/shared";
import { Redis } from "ioredis";
import { describe, expect, it } from "vitest";
import { createProject } from "../helpers.ts";
import { testRedisUrl } from "../services.ts";
import { createSession, eventsIn, startWithProject } from "./helpers.ts";

const urlOf = (projectId: string, jobId: string) =>
  `/api/projects/${projectId}/deploy/${jobId}/stream`;

/** Opens the stream over a real socket, because `inject` only returns when it has ended. */
async function openStream(start: Awaited<ReturnType<typeof startWithProject>>, jobId: string) {
  const { server } = start.app;
  if (!server.listening) await start.app.listen({ port: 0, host: "127.0.0.1" });
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const controller = new AbortController();
  const response = await fetch(origin + urlOf(start.project.id, jobId), {
    headers: { authorization: start.ada.authorization },
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  if (!response.body) throw new Error("No body");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  return {
    abort: () => { controller.abort(); },
    /** Reads until an event of this type has arrived. */
    async until(event: string) {
      while (!text.includes(`event: ${event}\n`)) {
        const { done, value } = await reader.read();
        if (done) throw new Error(`Ended before ${event}: ${text}`);
        text += value;
      }
    },
    async rest() {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return eventsIn(text);
        text += value;
      }
    },
  };
}

it("streams each step as it happens, and ends with ready", async () => {
  const start = await startWithProject();
  const session = await start.deploy(start.ada, start.project.id);
  const stream = await openStream(start, session.jobId);
  await stream.until("queued");
  for (const status of ["PROVISIONING", "SYNCING", "INSTALLING"] as const) {
    await start.report(session.id, { status });
    await stream.until(status.toLowerCase());
  }
  await start.report(session.id, { status: "READY" });
  expect(await stream.rest()).toEqual([
    { event: "queued", data: {} },
    { event: "provisioning", data: {} },
    { event: "syncing", data: {} },
    { event: "installing", data: {} },
    { event: "ready", data: { slug: session.slug } },
  ]);
});

it("does not repeat steps when the job starts over", async () => {
  const start = await startWithProject();
  const session = await start.deploy(start.ada, start.project.id);
  const stream = await openStream(start, session.jobId);
  for (const status of ["PROVISIONING", "SYNCING", "PROVISIONING", "SYNCING", "READY"] as const) {
    await start.report(session.id, { status });
  }
  expect((await stream.rest()).map(({ event }) => event)).toEqual([
    "queued", "provisioning", "syncing", "installing", "ready",
  ]);
});

it("ends with failed, and says why without internals", async () => {
  const start = await startWithProject();
  const session = await start.deploy(start.ada, start.project.id);
  const stream = await openStream(start, session.jobId);
  await start.report(session.id, { status: "PROVISIONING" });
  await stream.until("provisioning");
  await start.report(session.id, { status: "FAILED", errorCode: "INSTALL_FAILED" });
  const last = (await stream.rest()).at(-1);
  expect(last).toMatchObject({ event: "failed", data: { code: "DEPLOY_FAILED" } });
  expect(last?.data).toHaveProperty("message", expect.stringContaining("npm install"));
});

it.each(["INSTALL_FAILED", "START_FAILED"] as const)("shows what the app printed before %s", async (errorCode) => {
  const { app, ada, project, deploy, report } = await startWithProject();
  const session = await deploy(ada, project.id);
  await report(session.id, { status: "FAILED", errorCode, output: "E404\0 no-such-package" });
  // Also for a client that connects later, through any API.
  const last = eventsIn((await ada.send("GET", urlOf(project.id, session.jobId))).body).at(-1);
  expect(last?.data).toMatchObject({ code: "DEPLOY_FAILED", output: "E404 no-such-package" });
  // Not for ever.
  expect(await app.redis.pttl(`forge:deploy-output:${session.id}`)).toBeGreaterThan(0);
});

it("blames the connection, and not the app, when npm could not be reached", async () => {
  const { ada, project, deploy, report } = await startWithProject();
  const session = await deploy(ada, project.id);
  await report(session.id, { status: "FAILED", errorCode: "NETWORK_FAILED" });
  const last = eventsIn((await ada.send("GET", urlOf(project.id, session.jobId))).body).at(-1);
  expect(last?.data).toHaveProperty("message", expect.stringContaining("connection"));
  expect(last?.data).not.toHaveProperty("output");
});

it("ends when a newer deploy replaces this one", async () => {
  const start = await startWithProject();
  const first = await start.deploy(start.ada, start.project.id);
  const replaced = await openStream(start, first.jobId);
  await replaced.until("queued");
  await start.deploy(start.ada, start.project.id);
  expect((await replaced.rest()).at(-1)?.event).toBe("failed");
});

it("ends when the project is deleted", async () => {
  const start = await startWithProject();
  const session = await start.deploy(start.ada, start.project.id);
  const stream = await openStream(start, session.jobId);
  await stream.until("queued");
  await start.ada.send("DELETE", `/api/projects/${start.project.id}`);
  expect((await stream.rest()).at(-1)?.event).toBe("failed");
});

describe("a stream opened late", () => {
  it.each<[SandboxStatus, string[]]>([
    ["READY", ["queued", "provisioning", "syncing", "installing", "ready"]],
    ["FAILED", ["failed"]],
    ["STOPPED", ["failed"]],
    ["EXPIRED", ["failed"]],
  ])("gets everything about a session that is %s", async (status, expected) => {
    const { app, ada, project } = await startWithProject();
    const { jobId } = await createSession(app, { projectId: project.id, userId: ada.userId, status });
    const response = await ada.send("GET", urlOf(project.id, jobId));
    expect(eventsIn(response.body).map(({ event }) => event)).toEqual(expected);
  });
});

it("is 404 for an unknown job and for another project's job", async () => {
  const { ada, project, deploy } = await startWithProject();
  const other = await createProject(ada);
  const { jobId } = await deploy(ada, other.id);
  for (const id of [jobId, randomUUID(), "x".repeat(100)]) {
    expect((await ada.send("GET", urlOf(project.id, id))).statusCode).toBe(404);
  }
});

it("does not keep the API from closing, or leave a subscription behind", async () => {
  const start = await startWithProject();
  const session = await start.deploy(start.ada, start.project.id);
  const [left, open] = [await openStream(start, session.jobId), await openStream(start, session.jobId)];
  await Promise.all([left.until("queued"), open.until("queued")]);
  left.abort();
  await start.app.close();
  await open.rest();
  const redis = new Redis(testRedisUrl);
  expect(await redis.pubsub("CHANNELS", `*${session.id}*`)).toEqual([]);
  redis.disconnect();
});
