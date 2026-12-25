import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { services } from "../tests/infra/config.ts";
import { docker, getFrom, resourcesOf, routeOf, signUp } from "./stack.ts";

const redis = new Redis(services.redisUrl, { maxRetriesPerRequest: null });
const db = new pg.Client({ connectionString: services.databaseUrl });
const reaps = new Queue("reap", { connection: redis, prefix: "forge:jobs" });
const WAIT = { timeout: 30_000, interval: 250 };

beforeAll(() => db.connect());
afterAll(async () => {
  await reaps.close();
  redis.disconnect();
  await db.end();
});

const sessionOf = async (jobId: string) => {
  const { rows } = await db.query<{ id: string; status: string; errorCode: string | null }>(
    `SELECT "id", "status", "errorCode" FROM "SandboxSession" WHERE "jobId" = $1`,
    [jobId],
  );
  const [session] = rows;
  if (!session) throw new Error("No session");
  return session;
};

/** Deploys the starter template and returns where it runs. */
async function deployStarter(user: Awaited<ReturnType<typeof signUp>>) {
  const project = await user.createProject();
  const { jobId, events } = await user.deploy(project.id);
  const last = events.at(-1);
  if (last?.event !== "ready") throw new Error(`Not ready: ${JSON.stringify(last)}`);
  const { slug } = last.data;
  const route = await routeOf(redis, slug);
  if (!route) throw new Error("No route");
  return { project, jobId, events, slug, ...route };
}

it("deploys the starter template, serves it, pushes an edit, and reaps it when it expires", async () => {
  const user = await signUp();
  const { project, jobId, events, slug, sessionId, target } = await deployStarter(user);
  expect(events.map(({ event }) => event)).toEqual([
    "queued", "provisioning", "syncing", "installing", "ready",
  ]);

  const page = await getFrom(sessionId, target);
  expect(page.status).toBe(200);
  expect(page.body).toContain('<div id="root">');
  // Vite has compiled it, so the dependencies are there too.
  const module = await getFrom(sessionId, `${target}/src/App.tsx`);
  expect(module.status).toBe(200);
  expect(module.body).toContain("jsx");

  const marker = randomUUID();
  const app = `export default function App() { return <p>${marker}</p>; }\n`;
  await user.saveFile(project.id, "src/App.tsx", app);
  await vi.waitFor(async () => {
    expect((await getFrom(sessionId, `${target}/src/App.tsx`)).body).toContain(marker);
  }, WAIT);

  // As if 30 minutes had passed.
  await db.query(`UPDATE "SandboxSession" SET "expiresAt" = now() WHERE "id" = $1`, [sessionId]);
  const reap = await reaps.getJob(`reap-${sessionId}`);
  await reap?.promote();
  await vi.waitFor(async () => { expect(await resourcesOf(sessionId)).toEqual([]); }, WAIT);
  expect(await routeOf(redis, slug)).toBeUndefined();
  expect(await sessionOf(jobId)).toMatchObject({ status: "EXPIRED" });

  await user.call("DELETE", `/api/projects/${project.id}`);
});

it("a deploy that fails says why, and leaves nothing behind", async () => {
  const user = await signUp();
  const project = await user.createProject();
  const manifest = JSON.stringify({ name: "x", scripts: { postinstall: "exit 1" } });
  await user.saveFile(project.id, "package.json", manifest);
  const { jobId, events } = await user.deploy(project.id);
  const last = events.at(-1);
  expect(last).toMatchObject({ event: "failed", data: { code: "DEPLOY_FAILED" } });
  const session = await sessionOf(jobId);
  expect(session).toMatchObject({ status: "FAILED", errorCode: "INSTALL_FAILED" });
  expect(await resourcesOf(session.id)).toEqual([]);
  await user.call("DELETE", `/api/projects/${project.id}`);
});

it("deleting a project removes its sandbox and its route", async () => {
  const user = await signUp();
  const { project, sessionId, slug } = await deployStarter(user);
  expect(await resourcesOf(sessionId)).not.toEqual([]);
  expect((await user.call("DELETE", `/api/projects/${project.id}`)).status).toBe(204);
  await vi.waitFor(async () => { expect(await resourcesOf(sessionId)).toEqual([]); }, WAIT);
  expect(await routeOf(redis, slug)).toBeUndefined();
});

it("the runner has no credentials for the database or storage, and no Docker socket", async () => {
  const find = async (service: string) => {
    const label = ["com.docker.compose.project=forge-ai", `com.docker.compose.service=${service}`];
    const [container] = await docker.listContainers({ filters: { label } });
    if (!container) throw new Error(`${service} is not running`);
    return docker.getContainer(container.Id).inspect();
  };
  const runner = await find("runner");
  expect(runner.Config.Env.join("\n")).not.toMatch(/DATABASE|POSTGRES|S3_|JWT|GOOGLE/);
  expect(runner.Mounts).toEqual([]);
  expect(runner.Config.User).toBe("1000:1000"); // a number, which Kubernetes needs
  const shared = (name: Awaited<ReturnType<typeof find>>) =>
    Object.keys(name.NetworkSettings.Networks).filter(
      (network) => network in runner.NetworkSettings.Networks,
    );
  expect(shared(await find("postgres"))).toEqual([]);

  // The internal API, the metrics and the Docker API are not reachable from outside.
  for (const [service, port] of [
    ["api", "3001/tcp"], ["runner", "9464/tcp"], ["preview-proxy", "9464/tcp"], ["docker-socket-proxy", "2375/tcp"],
  ] as const) {
    const { NetworkSettings } = await find(service);
    expect(NetworkSettings.Ports[port] ?? null).toBeNull();
  }
});

it("the Docker API that the runner sees refuses anything but sandboxes", async () => {
  const [runner] = await docker.listContainers({
    filters: { label: ["com.docker.compose.project=forge-ai", "com.docker.compose.service=runner"] },
  });
  if (!runner) throw new Error("The runner is not running");
  const script = `
    const url = "http://docker-socket-proxy:2375/v1.48";
    const create = (body) => ({ method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    const requests = [
      ["/containers/forge-ai-postgres-1/json"], ["/containers/forge-ai-api-1/json"],
      ["/containers/forge-ai-api-1/exec", create({ Cmd: ["env"] })],
      ["/containers/forge-ai-redis-1", { method: "DELETE" }],
      ["/containers/create", create({ Image: "forge-sandbox:local", HostConfig: { Binds: ["/:/host"] } })],
      ["/images/json"], ["/volumes"], ["/info"], ["/secrets"],
    ];
    Promise.all(requests.map(([path, init]) => fetch(url + path, init).then((r) => r.status)))
      .then((all) => fetch(url + "/containers/json").then((r) => console.log(JSON.stringify([...all, r.status]))));`;
  const exec = await docker.getContainer(runner.Id).exec({
    Cmd: ["node", "-e", script],
    AttachStdout: true,
    Tty: true,
  });
  const chunks: Buffer[] = [];
  for await (const chunk of await exec.start({ Tty: true })) chunks.push(chunk as Buffer);
  expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual([...Array<number>(9).fill(403), 200]);
});
