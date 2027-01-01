import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { Redis } from "ioredis";
import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { previewTicketResponseSchema } from "../packages/shared/src/index.ts";
import { services } from "../tests/infra/config.ts";
import { askPreview, cookieOf, previewPort, resourcesOf, routeOf, signUp, signUpVerified } from "./stack.ts";

const redis = new Redis(services.redisUrl);
const db = new pg.Client({ connectionString: services.databaseUrl });
const WAIT = { timeout: 30_000, interval: 250 };

beforeAll(() => db.connect());
afterAll(async () => {
  redis.disconnect();
  await db.end();
});

const messagesOf = (ws: WebSocket) => {
  const messages: string[] = [];
  ws.on("message", (data: Buffer) => { messages.push(data.toString()); });
  return messages;
};

it("opens a private preview with a ticket, reloads it on an edit, and keeps it alive", async () => {
  const [user, stranger] = await Promise.all([signUpVerified(), signUp()]);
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
  expect((await askPreview(`${origin}/`)).status).toBe(401);

  // As if the sandbox had been idle for 29 minutes.
  const soon = `UPDATE "SandboxSession" SET "expiresAt" = now() + interval '1 minute' WHERE "id" = $1`;
  await db.query(soon, [sessionId]);

  const opened = await askPreview(ticket.url);
  expect(opened.status).toBe(303);
  expect((await askPreview(ticket.url)).status).toBe(401);
  const cookie = cookieOf(opened);
  const page = await askPreview(`${origin}/`, { headers: { cookie } });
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
  const client = await askPreview(`${origin}/@vite/client`, { headers: { cookie } });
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
  await askPreview(`${origin}/src/App.tsx`, { headers: { cookie } }); // Vite reports changes to what it has served
  const marker = randomUUID();
  await user.saveFile(project.id, "src/App.tsx", `export default () => <p>${marker}</p>;\n`);
  await vi.waitFor(() => { expect(messages.join()).toMatch(/"(?:update|full-reload)"/); }, WAIT);
  expect((await askPreview(`${origin}/src/App.tsx`, { headers: { cookie } })).body).toContain(marker);

  // The preview ends with its sandbox, for whoever still has it open.
  const closed = once(ws, "close");
  await user.call("DELETE", `/api/projects/${project.id}`);
  await closed;
  await vi.waitFor(async () => { expect(await resourcesOf(sessionId)).toEqual([]); }, WAIT);
  expect((await askPreview(`${origin}/`, { headers: { cookie } })).status).toBe(404);
});
