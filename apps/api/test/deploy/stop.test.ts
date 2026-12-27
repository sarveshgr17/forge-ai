import { expect, it } from "vitest";
import { type Actor, createActor, createProject, errorCode, setRole } from "../helpers.ts";
import { eventsIn, startWithProject } from "./helpers.ts";

const stop = (actor: Actor, projectId: string) => actor.send("DELETE", `/api/projects/${projectId}/deploy`);

it.each(["QUEUED", "READY"] as const)("ends a preview that is %s, and has its sandbox removed at once", async (status) => {
  const { ada, project, deploy, report, session, jobsOf } = await startWithProject();
  const { id, jobId } = await deploy(ada, project.id);
  if (status === "READY") await report(id, { status });
  expect((await stop(ada, project.id)).statusCode).toBe(204);

  const ended = await session(id);
  expect(ended.status).toBe("STOPPED");
  expect(ended.endedAt).not.toBeNull();
  const removals = (await jobsOf(id)).filter((job) => job.queueName === "reap" && job.delay === 0);
  expect(removals).toHaveLength(1);
  // Whoever follows the deploy is told.
  const stream = await ada.send("GET", `/api/projects/${project.id}/deploy/${jobId}/stream`);
  expect(eventsIn(stream.body)).toMatchObject([{ event: "failed", data: { message: "This preview was stopped." } }]);
});

it("does nothing when there is no preview, so it can be repeated", async () => {
  const { ada, project, deploy } = await startWithProject();
  expect((await stop(ada, project.id)).statusCode).toBe(204);
  await deploy(ada, project.id);
  expect((await stop(ada, project.id)).statusCode).toBe(204);
  expect((await stop(ada, project.id)).statusCode).toBe(204);
});

it("frees a place for another preview, and the refusal says which ones are running", async () => {
  const { app, ada, project, deploy } = await startWithProject();
  const [second, third] = await Promise.all([createProject(ada), createProject(ada)]);
  await app.prisma.project.update({ where: { id: project.id }, data: { name: "Bakery" } });
  await app.prisma.project.update({ where: { id: second.id }, data: { name: "Café" } });
  await deploy(ada, project.id);
  await deploy(ada, second.id);
  const refused = await ada.send("POST", `/api/projects/${third.id}/deploy`);
  expect(errorCode(refused)).toBe("SANDBOX_LIMIT_REACHED");
  expect(refused.json<{ error: { message: string } }>().error.message).toMatch(/Bakery.*Café/);

  await stop(ada, project.id);
  await deploy(ada, third.id);
});

it("is for editors", async () => {
  const { app, ada, project, deploy, session } = await startWithProject();
  const { id } = await deploy(ada, project.id);
  const [viewer, editor, outsider] = await Promise.all([createActor(app), createActor(app), createActor(app)]);
  await setRole(app, project.id, viewer, "VIEWER");
  await setRole(app, project.id, editor, "EDITOR");
  expect((await stop(viewer, project.id)).statusCode).toBe(403);
  expect((await stop(outsider, project.id)).statusCode).toBe(404);
  expect((await session(id)).endedAt).toBeNull();
  expect((await stop(editor, project.id)).statusCode).toBe(204);
});
