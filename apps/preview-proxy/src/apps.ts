import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline, Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { APP_API_PATH, APP_SESSION_HEADER } from "@forge/shared";
import { carrierOf } from "@forge/telemetry";
import type { Redis } from "ioredis";
import { createAppCookie } from "./cookie.ts";

const TIMEOUT_MS = 15_000;
/** A little more than the API takes, so that it is the one to say no. */
const MAX_BODY = 128 * 1024;

export class TooLarge extends Error {}
export class TooMany extends Error {}

/** For one app, so that a popular one leaves room for the others. */
const FILES_PER_MINUTE = 6000;

async function readBody(incoming: IncomingMessage): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of incoming) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new TooLarge();
    chunks.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** What generated apps need from the API: their files once published, and their database. */
export function createApps({
  api,
  redis,
  previewUrl,
  sitesUrl,
}: {
  api: { url: string; token: string };
  redis: Redis;
  previewUrl: string;
  sitesUrl: string;
}) {
  const cookies = {
    preview: createAppCookie({ baseUrl: previewUrl, isFramed: true }),
    live: createAppCookie({ baseUrl: sitesUrl, isFramed: false }),
  };

  type Init = Omit<RequestInit, "headers"> & { headers?: Record<string, string> };
  const ask = (path: string, { headers, ...init }: Init = {}) =>
    fetch(`${api.url}/internal${path}`, {
      ...init,
      headers: { authorization: `Bearer ${api.token}`, ...carrierOf(), ...headers },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
    });

  return {
    /** Undefined if there is no such file or app. */
    async serveFile(incoming: IncomingMessage, response: ServerResponse, name: string): Promise<boolean> {
      const path = (incoming.url ?? "").split("?", 1)[0] ?? "";
      let decoded: string;
      try {
        decoded = decodeURIComponent(path);
      } catch {
        return false;
      }
      const key = `forge:site-limit:${name}:${String(Math.floor(Date.now() / 60_000))}`;
      const results = await redis.multi().incr(key).expire(key, 120).exec();
      if (!results) throw new Error("Redis transaction aborted");
      for (const [error] of results) {
        if (error) throw error;
      }
      const count = results[0]?.[1];
      if (typeof count !== "number" || !Number.isFinite(count)) {
        throw new Error("Unexpected Redis rate-limit response");
      }
      if (count > FILES_PER_MINUTE) throw new TooMany();
      const etag = incoming.headers["if-none-match"];
      const isHead = incoming.method === "HEAD";
      const answer = await ask(`/sites/${name}/files?path=${encodeURIComponent(decoded)}`, {
        method: isHead ? "HEAD" : "GET",
        headers: etag === undefined ? {} : { "if-none-match": etag },
      });
      if (answer.status === 404) {
        await answer.body?.cancel();
        return false;
      }
      if (answer.status !== 200 && answer.status !== 304) {
        await answer.body?.cancel();
        throw new Error(`The API answered ${String(answer.status)}`);
      }
      const headers: Record<string, string> = {
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
      };
      for (const header of ["content-type", "cache-control", "etag", "content-length"]) {
        const value = answer.headers.get(header);
        if (value !== null) headers[header] = value;
      }
      if (isHead || answer.status === 304 || answer.body === null) {
        await answer.body?.cancel();
        response.writeHead(answer.status, headers).end();
        return true;
      }
      response.writeHead(answer.status, headers);
      pipeline(Readable.fromWeb(answer.body as WebReadableStream<Uint8Array>), response, () => undefined);
      return true;
    },

    /** A request to an app's own database. The caller has checked who may open the app. */
    async callData(
      incoming: IncomingMessage,
      response: ServerResponse,
      { environment, name }: { environment: "preview" | "live"; name: string },
    ): Promise<void> {
      const { method = "GET", url = "", headers } = incoming;
      const cookie = cookies[environment];
      const session = cookie.read(headers.cookie);
      const body = method === "GET" ? undefined : await readBody(incoming);
      const answer = await ask(`/apps/${environment}/${name}/${url.slice(APP_API_PATH.length)}`, {
        method,
        headers: {
          ...(session !== undefined && { [APP_SESSION_HEADER]: session }),
          ...(headers["content-type"] !== undefined && { "content-type": headers["content-type"] }),
        },
        ...(body && body.length > 0 && { body }),
      });
      const next = answer.headers.get(APP_SESSION_HEADER);
      response
        .writeHead(answer.status, {
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
          "content-type": answer.headers.get("content-type") ?? "application/json",
          ...(next !== null && { "set-cookie": cookie.write(next) }),
        })
        .end(Buffer.from(await answer.arrayBuffer()));
    },
  };
}
