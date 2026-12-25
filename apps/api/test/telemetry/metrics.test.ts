import type { FastifyInstance } from "fastify";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { buildInternalServer } from "../../src/internal/server.ts";
import { chat, chatUrl, openChat, settled, type Workspace } from "../ai/helpers.ts";
import { callTools, never, reply, scriptedModel, type Step, text, write } from "../ai/model.ts";
import { startWithProject } from "../deploy/helpers.ts";
import {
  createActor, createProject, INTERNAL_TOKEN, METRICS_TOKEN, PREVIEW_API_TOKEN, testConfig, testEnv,
  uniqueContent,
} from "../helpers.ts";

const scrape = (server: FastifyInstance, token = METRICS_TOKEN) =>
  server.inject({ url: "/metrics", headers: { authorization: `Bearer ${token}` } });

/** The value of the one series that has all of these labels. */
async function valueOf(server: FastifyInstance, name: string, labels: Record<string, string> = {}) {
  const lines = (await scrape(server)).body.split("\n").filter((line) => {
    const [series = ""] = line.split(" ");
    return series.replace(/\{.*/, "") === name &&
      Object.entries(labels).every(([key, value]) => series.includes(`${key}="${value}"`));
  });
  if (lines.length > 1) throw new Error(`Ambiguous: ${lines.join("\n")}`);
  return lines[0] === undefined ? undefined : Number(lines[0].split(" ").at(-1));
}

async function startChat(...steps: Step[]): Promise<Workspace & { internal: FastifyInstance }> {
  const app = await buildApp(testConfig, { model: scriptedModel(...steps) });
  onTestFinished(() => app.close());
  const internal = await buildInternalServer(app, testConfig);
  const ada = await createActor(app);
  return { app, internal, ada, project: await createProject(ada) };
}

it("is on the internal listener only, for the metrics token only", async () => {
  const { app, internal } = await startWithProject();
  expect((await scrape(app)).statusCode).toBe(404);
  const answer = await scrape(internal);
  expect(answer.statusCode).toBe(200);
  expect(answer.headers["content-type"]).toMatch(/^text\/plain; version=0\.0\.4/);
  for (const token of ["", "x", INTERNAL_TOKEN, PREVIEW_API_TOKEN]) {
    expect((await scrape(internal, token)).statusCode).toBe(401);
  }
  // Nor does that token open anything else.
  const url = "/internal/sandboxes/reconcile";
  const headers = { authorization: `Bearer ${METRICS_TOKEN}` };
  expect((await internal.inject({ method: "POST", url, headers, payload: {} })).statusCode).toBe(401);
});

it("does not exist without a token", async () => {
  const { internal } = await startWithProject(loadConfig({ ...testEnv, METRICS_TOKEN: "" }));
  expect((await scrape(internal, "")).statusCode).not.toBe(200);
  expect((await scrape(internal)).statusCode).not.toBe(200);
});

it("times requests by route, not by URL, and leaves out health checks", async () => {
  const { app, internal, ada, project } = await startWithProject();
  await ada.send("GET", `/api/projects/${project.id}/files`);
  await ada.send("GET", `/api/projects/${project.id}/files`);
  await app.inject("/nope/123");
  await app.inject("/health");
  const count = "forge_http_request_duration_seconds_count";
  const route = "/api/projects/:projectId/files";
  expect(await valueOf(internal, count, { route, method: "GET", status: "200" })).toBe(2);
  expect(await valueOf(internal, count, { route: "unmatched", status: "404" })).toBe(1);
  const { body } = await scrape(internal);
  expect(body).toContain('forge_http_request_duration_seconds_bucket{le="0.25"');
  expect(body).not.toMatch(/nope|route="\/health"/);
});

it("counts a turn's tokens and times its first one", async () => {
  const { internal, ada, project } = await startChat(
    callTools([write("a.ts", uniqueContent())], { input: 1000, output: 50, thinking: 20 }),
    reply("Done.", { input: 1200, output: 10 }),
  );
  await chat(ada, project.id);
  const model = "scripted";
  expect(await valueOf(internal, "forge_ai_tokens_total", { model, type: "prompt" })).toBe(2200);
  expect(await valueOf(internal, "forge_ai_tokens_total", { model, type: "completion" })).toBe(40);
  expect(await valueOf(internal, "forge_ai_tokens_total", { model, type: "thinking" })).toBe(20);
  expect(await valueOf(internal, "forge_ai_turns_total", { model, outcome: "completed" })).toBe(1);
  // One turn, however many steps it takes.
  expect(await valueOf(internal, "forge_ai_ttft_seconds_count", { model })).toBe(1);
});

it("times the start of a stream, not how long it stays open, and counts an aborted turn", async () => {
  const workspace = await startChat(async function* () {
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    yield* text("Hm");
    await never();
  });
  const { internal, project } = workspace;
  const stream = await openChat(workspace);
  await stream.until(({ event }) => event === "message");
  const labels = { route: chatUrl(":projectId"), status: "200" };
  expect(await valueOf(internal, "forge_http_request_duration_seconds_count", labels)).toBe(1);
  const ttft = await valueOf(internal, "forge_ai_ttft_seconds_sum");
  expect(ttft).toBeGreaterThanOrEqual(0.29);
  expect(ttft).toBeLessThan(3);
  stream.drop();
  await settled(workspace);
  await vi.waitFor(async () => {
    expect(await valueOf(internal, "forge_ai_turns_total", { outcome: "aborted" })).toBe(1);
  });
  expect(await valueOf(internal, "forge_ai_tokens_total", { type: "prompt" })).toBeGreaterThan(0);
  expect(await valueOf(internal, "forge_http_request_duration_seconds_count", labels)).toBe(1);
  expect((await scrape(internal)).body).not.toContain(project.id);
});

it("reports active sandboxes and how long deploys take, without saying whose", async () => {
  const { internal, ada, project, deploy, report, app } = await startWithProject();
  const session = await deploy(ada, project.id);
  // Other tests share the database, so only a lower bound is certain.
  expect(await valueOf(internal, "forge_sandboxes_active")).toBeGreaterThanOrEqual(1);
  expect(await valueOf(internal, "forge_deploy_duration_seconds_count")).toBeUndefined();
  await app.prisma.sandboxSession.update({
    where: { id: session.id }, data: { createdAt: new Date(Date.now() - 20_000) },
  });
  await report(session.id, { status: "READY" });
  await report(session.id, { status: "READY" }); // again, which is not accepted
  const outcome = { outcome: "ready" };
  expect(await valueOf(internal, "forge_deploy_duration_seconds_count", outcome)).toBe(1);
  expect(await valueOf(internal, "forge_deploy_duration_seconds_sum", outcome)).toBeCloseTo(20, 0);

  const other = await createProject(ada);
  await report((await deploy(ada, other.id)).id, { status: "FAILED", errorCode: "INSTALL_FAILED" });
  expect(await valueOf(internal, "forge_deploy_duration_seconds_count", { outcome: "INSTALL_FAILED" })).toBe(1);

  const { body } = await scrape(internal);
  for (const secret of [session.id, session.slug, session.jobId, project.id, ada.userId, ada.email]) {
    expect(body).not.toContain(secret);
  }
});

it("still answers when the database does not", async () => {
  const { app, internal } = await startWithProject();
  vi.spyOn(app.prisma.sandboxSession, "count").mockRejectedValue(new Error("down"));
  const answer = await scrape(internal);
  expect(answer.statusCode).toBe(200);
  expect(answer.body).toContain("forge_http_request_duration_seconds_count");
  expect(answer.body).not.toMatch(/^forge_sandboxes_active /m);
});
