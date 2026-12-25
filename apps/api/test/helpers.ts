import { generateKeyPairSync, randomInt, randomUUID } from "node:crypto";
import { authResponseSchema, errorResponseSchema } from "@forge/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { onTestFinished } from "vitest";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { testDatabaseUrl, testRedisUrl } from "./services.ts";

export const WEB_ORIGIN = "https://forge.test";
export const REFRESH_COOKIE = "forge_refresh";
export const PASSWORD = "correct horse battery";

const { privateKey } = generateKeyPairSync("ed25519");

export const testEnv = {
  DATABASE_URL: testDatabaseUrl,
  REDIS_URL: testRedisUrl,
  WEB_ORIGIN,
  JWT_PRIVATE_KEY: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  LOG_LEVEL: "silent",
};
export const testConfig = loadConfig(testEnv);

/** An app that closes with the current test. `extend` can add routes before it starts. */
export async function startApp(
  extend?: (app: FastifyInstance) => void,
): Promise<FastifyInstance> {
  const app = await buildApp(testConfig);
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
