import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  request,
  type RequestListener,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { PREVIEW_TICKET_JWT, previewRouteKey } from "@forge/shared";
import { Redis } from "ioredis";
import { SignJWT } from "jose";
import { pino } from "pino";
import { onTestFinished } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { loadConfig } from "../src/config.ts";
import { createProxyServer } from "../src/server.ts";

export const env = {
  LOG_LEVEL: "silent",
  REDIS_URL: process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
  INTERNAL_API_URL: "http://127.0.0.1:1",
  PREVIEW_API_TOKEN: "test-preview-token-0123456789abcdef",
  PREVIEW_SECRET: "test-preview-secret-0123456789abcdef",
  PREVIEW_URL: "http://preview.localhost:3002",
  SITES_URL: "http://apps.localhost:3002",
};

export const newSlug = () => randomUUID().replaceAll("-", "").slice(0, 24);
export const originOf = (slug: string) => `http://${slug}.preview.localhost:3002`;

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  return (server.address() as AddressInfo).port;
}

export interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface SendOptions {
  /** The Host header. By default the slug's. */
  host?: string;
  method?: string;
  headers?: OutgoingHttpHeaders;
  body?: string;
}

/** Signs a ticket like the API does, or almost like it. */
export function signTicket(
  slug: string,
  {
    expiresIn = 60,
    secret = env.PREVIEW_SECRET,
    audience = PREVIEW_TICKET_JWT.audience,
    algorithm = PREVIEW_TICKET_JWT.algorithm,
  }: { expiresIn?: number; secret?: string; audience?: string; algorithm?: string } = {},
): Promise<string> {
  return new SignJWT({ slug })
    .setProtectedHeader({ alg: algorithm })
    .setAudience(audience)
    .setSubject(randomUUID())
    .setJti(randomUUID())
    .setExpirationTime(Math.floor(Date.now() / 1000) + expiresIn)
    .sign(new TextEncoder().encode(secret));
}

/** What the API was told by the proxy. */
export async function startFakeApi() {
  const calls: { method: string; url: string; authorization: string }[] = [];
  const state = { status: 204 };
  const server = createServer((incoming, response) => {
    const { method = "", url = "", headers } = incoming;
    calls.push({ method, url, authorization: headers.authorization ?? "" });
    response.writeHead(state.status).end();
  });
  const url = `http://127.0.0.1:${String(await listen(server))}`;
  return { calls, state, url };
}

/** The proxy with one sandbox behind it, which answers with `handler`. */
export async function startProxy({
  handler = (_request, response) => { response.end("hello"); },
  overrides = {},
  activityIntervalMs,
}: {
  handler?: RequestListener;
  overrides?: Partial<typeof env>;
  activityIntervalMs?: number;
} = {}) {
  const redis = new Redis(env.REDIS_URL);
  onTestFinished(() => { redis.disconnect(); });

  /** Everything that reached the sandbox. */
  const seen: IncomingMessage[] = [];
  const upstream = createServer((incoming, response) => {
    seen.push(incoming);
    handler(incoming, response);
  });
  const sockets = new WebSocketServer({ noServer: true });
  upstream.on("upgrade", (incoming, socket, head) => {
    seen.push(incoming);
    sockets.handleUpgrade(incoming, socket, head, (ws) => {
      ws.on("message", (data, isBinary) => { ws.send(data, { binary: isBinary }); });
    });
  });
  const target = `http://127.0.0.1:${String(await listen(upstream))}`;

  const proxy = createProxyServer({
    config: loadConfig({ ...env, ...overrides }),
    redis,
    log: pino({ level: "silent" }),
    ...(activityIntervalMs !== undefined && { activityIntervalMs }),
  });
  const port = await listen(proxy.server);
  onTestFinished(() => proxy.close());

  const addRoute = async (route: { target?: string; ttlMs?: number } = {}) => {
    const slug = newSlug();
    const sessionId = randomUUID();
    const value = JSON.stringify({ sessionId, target: route.target ?? target });
    await redis.set(previewRouteKey(slug), value, "PX", route.ttlMs ?? 60_000);
    return { slug, sessionId };
  };
  const { slug, sessionId } = await addRoute();

  const send = (path: string, options: SendOptions = {}): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const { method = "GET", headers, body } = options;
      const host = options.host ?? new URL(originOf(slug)).host;
      const outgoing = request(
        { host: "127.0.0.1", port, path, method, agent: false, headers: { host, ...headers } },
        (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => (text += chunk));
          response.on("error", reject);
          response.on("end", () => {
            resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text });
          });
        },
      );
      outgoing.on("error", reject);
      outgoing.end(body);
    });

  const open = async (ticket: string, options: SendOptions = {}) =>
    send(`/__forge/open?ticket=${encodeURIComponent(ticket)}`, options);

  /** The `name=value` of a cookie for a slug. */
  const signIn = async (to = slug): Promise<string> => {
    const answer = await open(await signTicket(to), { host: new URL(originOf(to)).host });
    const [cookie] = answer.headers["set-cookie"] ?? [];
    if (cookie === undefined) throw new Error(`No cookie: ${String(answer.status)} ${answer.body}`);
    return cookie.split(";", 1)[0] ?? "";
  };

  const connect = (path: string, headers: Record<string, string>, protocols: string[] = []) => {
    const host = new URL(originOf(slug)).host;
    const ws = new WebSocket(`ws://127.0.0.1:${String(port)}${path}`, protocols, {
      headers: { host, ...headers },
    });
    onTestFinished(() => { ws.terminate(); });
    return ws;
  };

  return {
    redis, port, target, seen, sockets, slug, sessionId, addRoute, send, open, signIn, connect, proxy,
  };
}

/** Resolves when the connection is open, or with the status that refused it. */
export function outcomeOf(ws: WebSocket): Promise<"open" | number> {
  return new Promise((resolve, reject) => {
    ws.once("open", () => { resolve("open"); });
    ws.once("unexpected-response", (outgoing, response) => {
      outgoing.destroy();
      resolve(response.statusCode ?? 0);
    });
    ws.once("error", reject);
  });
}
