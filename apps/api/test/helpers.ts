import { generateKeyPairSync, randomInt, randomUUID } from "node:crypto";
import {
  authResponseSchema,
  errorResponseSchema,
  type Project,
  type ProjectRole,
  projectSchema,
  type SnapshotDetail,
  snapshotDetailSchema,
} from "@forge/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { Redis } from "ioredis";
import { afterAll, onTestFinished } from "vitest";
import { buildApp } from "../src/app.ts";
import { type Config, loadConfig } from "../src/config.ts";
import { testDatabaseUrl, testRedisUrl, testS3Env } from "./services.ts";

export const WEB_ORIGIN = "https://forge.test";
export const REFRESH_COOKIE = "forge_refresh";
export const PASSWORD = "correct horse battery";

export const INTERNAL_TOKEN = "test-internal-token-0123456789abcdef";
export const METRICS_TOKEN = "test-metrics-token-0123456789abcdef";
export const PREVIEW_API_TOKEN = "test-preview-token-0123456789abcdef";
export const PREVIEW_SECRET = "test-preview-secret-0123456789abcdef";
export const PREVIEW_URL = "https://preview.forge.test";
export const SITES_URL = "https://apps.forge.test";

const { privateKey } = generateKeyPairSync("ed25519");

/** Each test file has its own job queues, so a runner that is up never sees these jobs. */
const QUEUE_PREFIX = `forge-test:${randomUUID()}`;

export const testEnv = {
  DATABASE_URL: testDatabaseUrl,
  REDIS_URL: testRedisUrl,
  WEB_ORIGIN,
  JWT_PRIVATE_KEY: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  LOG_LEVEL: "silent",
  INTERNAL_API_TOKEN: INTERNAL_TOKEN,
  METRICS_TOKEN,
  PREVIEW_API_TOKEN,
  PREVIEW_SECRET,
  PREVIEW_URL,
  SITES_URL,
  STRIPE_DISABLED: "true",
  EMAIL_DISABLED: "true",
  QUEUE_PREFIX,
  ...testS3Env,
};
export const testConfig = loadConfig(testEnv);

/** Settings under which every S3 request is refused. */
export const storageDownConfig = loadConfig({ ...testEnv, S3_ENDPOINT: "http://127.0.0.1:1" });

afterAll(async () => {
  const redis = new Redis(testRedisUrl);
  const keys = await redis.keys(`${QUEUE_PREFIX}:*`);
  if (keys.length > 0) await redis.del(keys);
  redis.disconnect();
});

/** An app that closes with the current test. `extend` can add routes before it starts. */
export async function startApp(
  extend?: (app: FastifyInstance) => void,
  config: Config = testConfig,
): Promise<FastifyInstance> {
  const app = await buildApp(config);
  onTestFinished(() => app.close());
  extend?.(app);
  await app.ready();
  return app;
}

/** A random address, so tests do not share rate limits in Redis. */
export function randomIp(): string {
  return `10.${String(randomInt(256))}.${String(randomInt(256))}.${String(randomInt(1, 255))}`;
}

export function uniqueEmail(): string {
  return `user-${randomUUID()}@example.com`;
}

interface PostOptions {
  body?: string | object;
  refreshToken?: string;
  headers?: Record<string, string>;
  ip?: string;
}

export function post(
  app: FastifyInstance,
  url: string,
  { body, refreshToken, headers = {}, ip = randomIp() }: PostOptions = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: "POST",
    url,
    headers,
    remoteAddress: ip,
    ...(body === undefined ? {} : { payload: body }),
    ...(refreshToken === undefined ? {} : { cookies: { [REFRESH_COOKIE]: refreshToken } }),
  });
}

export function refreshCookie(response: LightMyRequestResponse) {
  return response.cookies.find((cookie) => cookie.name === REFRESH_COOKIE);
}

export function refreshTokenOf(response: LightMyRequestResponse): string {
  const cookie = refreshCookie(response);
  if (!cookie) throw new Error(`No refresh cookie: ${String(response.statusCode)} ${response.body}`);
  return cookie.value;
}

export function authBody(response: LightMyRequestResponse) {
  return authResponseSchema.parse(response.json());
}

export function errorCode(response: LightMyRequestResponse): string {
  return errorResponseSchema.parse(response.json()).error.code;
}

/** Signs up a new user, and returns the response's useful parts. */
export async function signup(app: FastifyInstance, email = uniqueEmail()) {
  const response = await post(app, "/api/auth/signup", {
    body: { email, name: "Ada", password: PASSWORD },
  });
  const { user, accessToken } = authBody(response);
  return { user, accessToken, email, refreshToken: refreshTokenOf(response) };
}

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A signed-in user: `await ada.send("GET", "/api/projects")`. */
export interface Actor {
  userId: string;
  email: string;
  /** The header that `send` signs in with. */
  authorization: string;
  send: (method: Method, url: string, body?: object) => Promise<LightMyRequestResponse>;
}

export async function createActor(app: FastifyInstance): Promise<Actor> {
  const { user, accessToken, email } = await signup(app);
  const authorization = `Bearer ${accessToken}`;
  return {
    userId: user.id,
    email,
    authorization,
    send: (method, url, body) =>
      app.inject({
        method,
        url,
        headers: { authorization },
        ...(body === undefined ? {} : { payload: body }),
      }),
  };
}

export async function createProject(owner: Actor, name = "Demo"): Promise<Project> {
  const response = await owner.send("POST", "/api/projects", { name });
  if (response.statusCode !== 201) throw new Error(`Not created: ${response.body}`);
  return projectSchema.parse(response.json());
}

/** Writes the row directly, so that other tests do not depend on the member routes. */
export async function setRole(
  app: FastifyInstance,
  projectId: string,
  { userId }: Actor,
  role: ProjectRole,
): Promise<void> {
  await app.prisma.projectMember.create({ data: { projectId, userId, role } });
}

export async function headOf(actor: Actor, projectId: string): Promise<SnapshotDetail> {
  const response = await actor.send("GET", `/api/projects/${projectId}/files`);
  return snapshotDetailSchema.parse(response.json());
}

/** A value no other test stores, so that its blob is new. */
export function uniqueContent(): string {
  return `// ${randomUUID()}\n`;
}
