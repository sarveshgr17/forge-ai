import { deployResponseSchema } from "@forge/shared";
import { expect, it, vi } from "vitest";
import {
  type Actor,
  createActor,
  createProject,
  errorCode,
  setRole,
  testConfig,
} from "../helpers.ts";
import { createSession, type DeployApi, startDeployApi, startWithProject } from "./helpers.ts";

const MINUTE = 60_000;

const deployTo = (actor: Actor, projectId: string) =>
  actor.send("POST", `/api/projects/${projectId}/deploy`);

const liveSessions = ({ app }: DeployApi, where: { userId?: string; projectId?: string }) =>
  app.prisma.sandboxSession.findMany({ where: { ...where, endedAt: null } });

it("answers 202 with a job ID, and queues the deploy and its reaping", async () => {
  const { ada, project, app, jobsOf } = await startWithProject();
  const before = Date.now();
  const response = await deployTo(ada, project.id);
  expect(response.statusCode).toBe(202);
  const { jobId } = deployResponseSchema.parse(response.json());

  const session = await app.prisma.sandboxSession.findUniqueOrThrow({ where: { jobId } });
  expect(session).toMatchObject({
    projectId: project.id,
    userId: ada.userId,
    snapshotId: project.headSnapshotId,
    status: "QUEUED",
    provider: "DOCKER",
  });
  expect(session.slug).toMatch(/^[a-z0-9]{24}$/);
  expect(session.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 30 * MINUTE);
  expect(session.expiresAt.getTime()).toBeLessThan(before + 31 * MINUTE);

  const jobs = await jobsOf(session.id);
  expect(jobs.map((job) => job.queueName).sort()).toEqual(["deploy", "reap"]);
  const { id: sessionId, slug } = session;
  const deploy = jobs.find((job) => job.queueName === "deploy");
  expect(deploy?.id).toBe(jobId);
  expect(deploy?.data).toMatchObject({ sessionId, slug });
  const reap = jobs.find((job) => job.queueName === "reap");
  expect(reap?.data).toEqual({ sessionId, slug });
  expect(reap?.delay).toBeGreaterThan(29 * MINUTE);
});

it("records the provider that is configured", async () => {
  const api = await startWithProject({ ...testConfig, sandbox: { ...testConfig.sandbox, provider: "K8S" } });
  await deployTo(api.ada, api.project.id);
  expect(await liveSessions(api, { projectId: api.project.id })).toMatchObject([{ provider: "K8S" }]);
});

it("refuses a VIEWER and an outsider, and creates nothing", async () => {
  const api = await startWithProject();
  const [viewer, outsider] = await Promise.all([createActor(api.app), createActor(api.app)]);
  await setRole(api.app, api.project.id, viewer, "VIEWER");
  expect((await deployTo(viewer, api.project.id)).statusCode).toBe(403);
  expect((await deployTo(outsider, api.project.id)).statusCode).toBe(404);
  expect(await liveSessions(api, { projectId: api.project.id })).toEqual([]);
});

it("refuses a third active sandbox, until one of the others has ended", async () => {
  const api = await startWithProject();
  const { ada, deploy, report } = api;
  const [second, third] = await Promise.all([createProject(ada), createProject(ada)]);
  const first = await deploy(ada, api.project.id);
  await deploy(ada, second.id);

  const refused = await deployTo(ada, third.id);
  expect(refused.statusCode).toBe(409);
  expect(errorCode(refused)).toBe("SANDBOX_LIMIT_REACHED");
  expect(await liveSessions(api, { projectId: third.id })).toEqual([]);

  await report(first.id, { status: "FAILED", errorCode: "INSTALL_FAILED" });
  expect((await deployTo(ada, third.id)).statusCode).toBe(202);
});

it("keeps the cap when many deploys start at once", async () => {
  const api = await startDeployApi();
  const ada = await createActor(api.app);
  const projects = await Promise.all(Array.from({ length: 8 }, () => createProject(ada)));
  const responses = await Promise.all(projects.map(({ id }) => deployTo(ada, id)));
  const statuses = responses.map((response) => response.statusCode).sort();
  expect(statuses).toEqual([202, 202, 409, 409, 409, 409, 409, 409]);
  expect(await liveSessions(api, { userId: ada.userId })).toHaveLength(2);
});

it("counts sandboxes per user, not per project owner", async () => {
  const { app, ada, project, deploy } = await startWithProject();
  const others = await Promise.all([createProject(ada), createProject(ada)]);
  await deploy(ada, project.id);
  await deploy(ada, others[0].id);
  const eve = await createActor(app);
  await setRole(app, others[1].id, eve, "EDITOR");
  expect((await deployTo(eve, others[1].id)).statusCode).toBe(202);
});

it("a redeploy replaces the project's sandbox, even at the cap", async () => {
  const api = await startWithProject();
  const { ada, project, deploy, session, jobsOf } = api;
  const other = await createProject(ada);
  await deploy(ada, other.id);
  const old = await deploy(ada, project.id);
  const next = await deploy(ada, project.id);

  expect(await session(old.id)).toMatchObject({ status: "STOPPED" });
  expect((await session(old.id)).endedAt).not.toBeNull();
  expect(next.slug).toBe(old.slug);
  expect(await liveSessions(api, { projectId: project.id })).toMatchObject([{ id: next.id }]);
  // One job waits for the old sandbox's time to run out. The other removes it now.
  const reaps = (await jobsOf(old.id)).filter((job) => job.queueName === "reap");
  expect(reaps.filter((job) => job.delay === 0)).toHaveLength(1);
});

it("a redeploy keeps a sandbox that is ready, and its address", async () => {
  const { ada, project, deploy, report, session, jobsOf } = await startWithProject();
  const first = await deploy(ada, project.id);
  await report(first.id, { status: "READY" });
  const again = await deploy(ada, project.id);
  expect(again).toMatchObject({ id: first.id, slug: first.slug, status: "QUEUED" });
  expect(again.jobId).not.toBe(first.jobId);
  const jobs = await jobsOf(first.id);
  expect(jobs.find(({ id }) => id === again.jobId)?.data).toMatchObject({ reuse: true });
  expect(jobs.filter(({ queueName, delay }) => queueName === "reap" && delay === 0)).toEqual([]);
  expect(await report(first.id, { status: "READY" }).then((r) => r.json<object>())).toMatchObject({ accepted: true });
  expect((await session(first.id)).endedAt).toBeNull();
});

it("a redeploy replaces a sandbox that is somebody else's, or that must end soon", async () => {
  const { app, ada, project, deploy, session } = await startWithProject();
  const eve = await createActor(app);
  await setRole(app, project.id, eve, "EDITOR");
  const hers = await createSession(app, { projectId: project.id, userId: eve.userId, status: "READY" });
  const next = await deploy(ada, project.id);
  expect(next.id).not.toBe(hers.id);
  expect(await session(hers.id)).toMatchObject({ status: "STOPPED" });

  const createdAt = new Date(Date.now() - 225 * MINUTE);
  await app.prisma.sandboxSession.update({ where: { id: next.id }, data: { status: "READY", createdAt } });
  expect((await deploy(ada, project.id)).id).not.toBe(next.id);
});

it("leaves one sandbox when the same project is deployed several times at once", async () => {
  const api = await startWithProject();
  const { ada, project } = api;
  const responses = await Promise.all(Array.from({ length: 6 }, () => deployTo(ada, project.id)));
  expect(responses.map((response) => response.statusCode)).toEqual(Array(6).fill(202));
  expect(await liveSessions(api, { projectId: project.id })).toHaveLength(1);
});

it("does not deadlock with chats and edits by the same user", async () => {
  const { app, ada, project } = await startWithProject();
  const { reserveTokens } = await import("../../src/modules/billing/quota.ts");
  const reserve = () =>
    reserveTokens(app.prisma, {
      userId: ada.userId,
      projectId: project.id,
      turnId: crypto.randomUUID(),
      model: "test",
      tokens: 1,
    });
  const work = Array.from({ length: 10 }, () => [
    deployTo(ada, project.id).then((response) => { expect(response.statusCode).toBe(202); }),
    reserve(),
  ]);
  await Promise.all(work.flat());
});

it("ends the session and answers 503 when the job cannot be queued", async () => {
  const { app, ada, project } = await startWithProject();
  vi.spyOn(app.jobs, "deploy").mockRejectedValue(new Error("Redis is down"));
  const response = await deployTo(ada, project.id);
  expect(response.statusCode).toBe(503);
  const sessions = await app.prisma.sandboxSession.findMany({ where: { projectId: project.id } });
  expect(sessions).toMatchObject([{ status: "FAILED", errorCode: "QUEUE_UNAVAILABLE" }]);
});

it("deleting a project has its sandbox removed", async () => {
  const { ada, project, deploy, jobsOf } = await startWithProject();
  const session = await deploy(ada, project.id);
  expect((await ada.send("DELETE", `/api/projects/${project.id}`)).statusCode).toBe(204);
  const { id: sessionId, slug } = session;
  const reaps = (await jobsOf(sessionId)).filter((job) => job.queueName === "reap");
  expect(reaps.find((job) => job.delay === 0)?.data).toEqual({ sessionId, slug });
});

it("the cap and the lifetimes come from the configuration", async () => {
  const sandbox = { ...testConfig.sandbox, maxPerUser: 1, idleTtlMs: 5 * MINUTE };
  const { app, deploy } = await startDeployApi({ ...testConfig, sandbox });
  const ada = await createActor(app);
  const [one, two] = await Promise.all([createProject(ada), createProject(ada)]);
  const session = await deploy(ada, one.id);
  expect(session.expiresAt.getTime()).toBeLessThan(Date.now() + 6 * MINUTE);
  expect((await deployTo(ada, two.id)).statusCode).toBe(409);
});

it("a sandbox that ended does not count", async () => {
  const { app, ada, project } = await startWithProject();
  for (const status of ["FAILED", "STOPPED", "EXPIRED"] as const) {
    await createSession(app, { projectId: project.id, userId: ada.userId, status });
  }
  expect((await deployTo(ada, project.id)).statusCode).toBe(202);
});
