import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { type IncomingHttpHeaders, request } from "node:http";
import { Redis } from "ioredis";
import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { previewTicketResponseSchema } from "../packages/shared/src/index.ts";
import { services } from "../tests/infra/config.ts";
import { previewPort, resourcesOf, routeOf, signUp } from "./stack.ts";

const redis = new Redis(services.redisUrl);
const db = new pg.Client({ connectionString: services.databaseUrl });
const WAIT = { timeout: 30_000, interval: 250 };

beforeAll(() => db.connect());
afterAll(async () => {
  redis.disconnect();
  await db.end();
});

interface Answer { status: number; headers: IncomingHttpHeaders; body: string }

/** Not `fetch`, which cannot set `Host`, and not every system resolves *.localhost. */
const get = (url: string, headers: Record<string, string> = {}): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const { host, pathname, search } = new URL(url);
    const options = {
      host: "127.0.0.1", port: previewPort, path: pathname + search, headers: { host, ...headers }, agent: false,
    };
    request(options, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => {
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body });
      });
    }).on("error", reject).end();
  });

const messagesOf = (ws: WebSocket) => {
  const messages: string[] = [];
  ws.on("message", (data: Buffer) => { messages.push(data.toString()); });
  return messages;
};

it("opens a private preview with a ticket, reloads it on an edit, and keeps it alive", async () => {
  const [user, stranger] = await Promise.all([signUp(), signUp()]);
  const project = await user.createProject();
  const { events } = await user.deploy(project.id);
  const last = events.at(-1);
  if (last?.event !== "ready") throw new Error(`Not ready: ${JSON.stringify(last)}`);
  const { slug } = last.data;
  const sessionId = (await routeOf(redis, slug))?.sessionId ?? "";

  // Who may have a ticket, and what it is good for.
  const ticketPath = `/api/projects/${project.id}/preview-ticket`;
  expect((await stranger.call("POST", ticketPath)).status).toBe(404);
  const ticket = previewTicketResponseSchema.parse(await (await user.call("POST", ticketPath)).json());
  const { origin, host } = new URL(ticket.url);
  expect(host).toBe(`${slug}.preview.localhost:${String(previewPort)}`);
  expect((await get(`${origin}/`)).status).toBe(401);

  // As if the sandbox had been idle for 29 minutes.
  const soon = `UPDATE "SandboxSession" SET "expiresAt" = now() + interval '1 minute' WHERE "id" = $1`;
  await db.query(soon, [sessionId]);

  const opened = await get(ticket.url);
  expect(opened.status).toBe(303);
  expect((await get(ticket.url)).status).toBe(401);
  const cookie = opened.headers["set-cookie"]?.[0]?.split(";", 1)[0] ?? "";
  const page = await get(`${origin}/`, { cookie });
  expect(page).toMatchObject({ status: 200 });
  expect(page.body).toContain('<div id="root">');

  await vi.waitFor(async () => {
    const { rows } = await db.query<{ minutes: string }>(
      `SELECT extract(epoch FROM "expiresAt" - now()) / 60 AS "minutes" FROM "SandboxSession" WHERE "id" = $1`,
      [sessionId],
    );
    expect(Number(rows[0]?.minutes)).toBeGreaterThan(28);
  }, WAIT);

  // Vite's client connects with a token that is in its script.
  const client = await get(`${origin}/@vite/client`, { cookie });
  const token = /wsToken = "([^"]+)"/.exec(client.body)?.[1] ?? "";
  expect(token).not.toBe("");
  const connect = (headers: Record<string, string>) =>
    new WebSocket(`ws://127.0.0.1:${String(previewPort)}/?token=${token}`, "vite-hmr", {
      headers: { host, origin, ...headers },
    });
  const refused = connect({});
  const [, answer] = (await once(refused, "unexpected-response")) as [unknown, { statusCode: number }];
  expect(answer.statusCode).toBe(401);

  const ws = connect({ cookie });
  const messages = messagesOf(ws);
  await once(ws, "open");
  await vi.waitFor(() => { expect(messages.join()).toContain('"connected"'); }, WAIT);
  await get(`${origin}/src/App.tsx`, { cookie }); // Vite reports changes to what it has served
  const marker = randomUUID();
  await user.saveFile(project.id, "src/App.tsx", `export default () => <p>${marker}</p>;\n`);
  await vi.waitFor(() => { expect(messages.join()).toMatch(/"(?:update|full-reload)"/); }, WAIT);
  expect((await get(`${origin}/src/App.tsx`, { cookie })).body).toContain(marker);

  // The preview ends with its sandbox, for whoever still has it open.
  const closed = once(ws, "close");
  await user.call("DELETE", `/api/projects/${project.id}`);
  await closed;
  await vi.waitFor(async () => { expect(await resourcesOf(sessionId)).toEqual([]); }, WAIT);
  expect((await get(`${origin}/`, { cookie })).status).toBe(404);
});
