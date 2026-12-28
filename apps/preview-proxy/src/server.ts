import { createServer, type IncomingMessage, type Server, type ServerResponse, STATUS_CODES } from "node:http";
import type { Duplex } from "node:stream";
import {
  APP_API_PATH,
  PREVIEW_OPEN_PATH,
  PREVIEW_RESERVED_PATH,
  type PreviewRoute,
  previewOrigin,
  previewSlugSchema,
  siteNameSchema,
} from "@forge/shared";
import { openSpan, SpanKind } from "@forge/telemetry";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { Registry } from "prom-client";
import { createActivityReporter } from "./activity.ts";
import { createApps, TooLarge, TooMany } from "./apps.ts";
import type { Config } from "./config.ts";
import { createCookies } from "./cookie.ts";
import { createForwarder } from "./proxy.ts";
import { findRoute } from "./routes.ts";
import { createMetrics } from "./telemetry.ts";
import { createTicketRedeemer } from "./ticket.ts";

/** How long requests in progress may take when we shut down. */
const CLOSE_TIMEOUT_MS = 5000;

/** An answer of the proxy itself. */
class Refusal extends Error {
  readonly status: number;

  constructor(status: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this.status = status;
  }
}

const notFound = () => new Refusal(404, "This preview does not exist, or it has ended.");
const unreachable = (cause: unknown) => new Refusal(502, "The app did not answer.", { cause });
function toRefusal(error: unknown): Refusal {
  if (error instanceof Refusal) return error;
  if (error instanceof TooLarge) return new Refusal(413, "This is too much data for one request.");
  if (error instanceof TooMany) return new Refusal(429, "This app has too many visitors. Try again in a minute.");
  return new Refusal(503, "This is unavailable at the moment. Try again.", { cause: error });
}

/** Only what the sandbox could take for `..`: an app's own paths may have any other escape. */
function isUnsafePath(url: string): boolean {
  const path = (url.split("?", 1)[0] ?? "")
    .replace(/%2e/gi, ".")
    .replace(/%(?:2f|5c)/gi, "/");
  return (
    !path.startsWith("/") ||
    path.includes("\\") ||
    /%(?:[01][0-9a-f]|7f)/i.test(path) ||
    /(?:^|\/)\.{1,2}(?:\/|$)/.test(path)
  );
}

export interface ProxyServer {
  server: Server;
  metrics: Registry;
  /** Ends open WebSockets, and waits a little for requests. */
  close: () => Promise<void>;
}

export function createProxyServer({
  config: { baseUrl, sitesUrl, secret, api },
  redis,
  log,
  activityIntervalMs,
}: {
  config: Config;
  /** The caller closes it. */
  redis: Redis;
  log: Logger;
  activityIntervalMs?: number;
}): ProxyServer {
  const cookies = createCookies({ secret, baseUrl });
  const redeem = createTicketRedeemer({ redis, secret });
  const forward = createForwarder(cookies);
  const reportActivity = createActivityReporter({ api, log, intervalMs: activityIntervalMs });
  const webSockets = new Set<Duplex>();
  const metrics = createMetrics(() => webSockets.size);
  const apps = createApps({ api, redis, previewUrl: baseUrl, sitesUrl });
  const suffix = `.${new URL(baseUrl).hostname}`;
  const siteSuffix = `.${new URL(sitesUrl).hostname}`;

  /** The port is ignored, because the one we listen on need not be the one that browsers see. */
  const hostOf = (incoming: IncomingMessage) =>
    (incoming.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");

  /** The published app that a request is for. */
  function siteOf(incoming: IncomingMessage): string | undefined {
    const host = hostOf(incoming);
    if (!host.endsWith(siteSuffix)) return undefined;
    const name = siteNameSchema.safeParse(host.slice(0, -siteSuffix.length));
    return name.success ? name.data : undefined;
  }

  function slugOf(incoming: IncomingMessage): string | undefined {
    const host = hostOf(incoming);
    if (!host.endsWith(suffix)) return undefined;
    const slug = previewSlugSchema.safeParse(host.slice(0, -suffix.length));
    return slug.success ? slug.data : undefined;
  }

  async function findPreview(incoming: IncomingMessage) {
    const slug = slugOf(incoming);
    const route = slug === undefined ? undefined : await findRoute(redis, slug);
    if (slug === undefined || !route) throw notFound();
    return { slug, route, origin: previewOrigin(baseUrl, slug) };
  }

  /** Throws a Refusal unless this browser may use the preview. */
  async function authorize(
    incoming: IncomingMessage,
    { slug, route, origin }: { slug: string; route: PreviewRoute; origin: string },
  ): Promise<Date> {
    const until = await cookies.verify(incoming.headers.cookie, slug);
    if (!until) throw new Refusal(401, "Open this preview from Forge.ai.");
    // The cookie is SameSite=None, so other sites, and other previews, can send it too.
    if (incoming.headers.origin !== undefined && incoming.headers.origin !== origin) {
      throw new Refusal(403, "Requests from other sites are not allowed.");
    }
    reportActivity(route.sessionId);
    return until;
  }

  /** Paths that could mean something else to the API do not get there. */
  const isDataPath = (path: string) =>
    path.startsWith(APP_API_PATH) && /^[\w-]+(?:\/[\w-]+)*$/.test(path.slice(APP_API_PATH.length));

  /** Everybody may open a published app, so there is nobody to check. */
  async function serveSite(incoming: IncomingMessage, response: ServerResponse, name: string): Promise<void> {
    const { url = "", method, headers } = incoming;
    const path = url.split("?", 1)[0] ?? "";
    if (path.startsWith(PREVIEW_RESERVED_PATH)) {
      if (!isDataPath(path)) throw new Refusal(404, "Not found.");
      // The cookie is SameSite=Lax, which other apps on our domain get around.
      if (headers.origin !== undefined && headers.origin !== previewOrigin(sitesUrl, name)) {
        throw new Refusal(403, "Requests from other sites are not allowed.");
      }
      await apps.callData(incoming, response, { environment: "live", name });
      return;
    }
    if (method !== "GET" && method !== "HEAD") throw new Refusal(405, "This app only has pages.");
    if (!(await apps.serveFile(incoming, response, name))) {
      throw new Refusal(404, "There is nothing at this address.");
    }
  }

  function logRefusal(incoming: IncomingMessage, { status, cause }: Refusal): void {
    // Not the query, which can contain a ticket.
    const path = incoming.url?.split("?", 1)[0];
    const details = { status, host: incoming.headers.host, path, err: cause };
    if (status >= 500) log.warn(details, "Refused");
    else log.debug(details, "Refused");
  }

  /** Times and traces a request. Neither may say whose preview it is, or what it asks for. */
  function measure(incoming: IncomingMessage, response: ServerResponse) {
    const start = performance.now();
    // Not a trace that the browser sent: anybody could send us one.
    const { span, run } = openSpan("preview proxy", {
      kind: SpanKind.SERVER,
      attributes: { "http.request.method": incoming.method ?? "" },
      parent: {},
    });
    let kind: "app" | "proxy" = "proxy";
    response.once("close", () => {
      const status = response.headersSent ? String(response.statusCode) : "aborted";
      metrics.request(kind, status, (performance.now() - start) / 1000);
      span.updateName(`preview ${kind}`).setAttribute("http.response.status_code", status).end();
    });
    return { run, passOn: () => { kind = "app"; } };
  }

  const server = createServer((incoming, response) => {
    const refuse = (error: unknown) => {
      const refusal = toRefusal(error);
      logRefusal(incoming, refusal);
      if (response.headersSent || response.destroyed) {
        response.destroy();
        return;
      }
      response
        .writeHead(refusal.status, {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          connection: "close", // the body may not have been read
        })
        .end(refusal.message);
    };

    const handle = async (passOn?: () => void) => {
      const { url = "", method } = incoming;
      if (isUnsafePath(url)) throw new Refusal(400, "Invalid path.");
      const path = url.split("?", 1)[0] ?? "";

      const site = siteOf(incoming);
      if (site !== undefined) {
        passOn?.();
        await serveSite(incoming, response, site);
        return;
      }
      if (slugOf(incoming) === undefined) {
        // For health checks, which ask by address.
        if (path === "/ready") await redis.ping();
        else if (path !== "/health") throw notFound();
        response.end("ok");
        return;
      }
      const preview = await findPreview(incoming);
      const { slug, route, origin } = preview;

      if (path.startsWith(PREVIEW_RESERVED_PATH)) {
        if (isDataPath(path)) {
          await authorize(incoming, preview);
          await apps.callData(incoming, response, { environment: "preview", name: slug });
          return;
        }
        if (path !== PREVIEW_OPEN_PATH || method !== "GET") throw notFound();
        const ticket = new URL(url, origin).searchParams.get("ticket") ?? "";
        const claims = await redeem(ticket, slug);
        if (!claims) throw new Refusal(401, "This link has expired. Open the preview from Forge.ai.");
        response
          .writeHead(303, {
            location: "/",
            "set-cookie": await cookies.issue({ slug, userId: claims.sub }),
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          })
          .end();
        return;
      }

      await authorize(incoming, preview);
      const onUnreachable = (cause: unknown) => { refuse(unreachable(cause)); };
      passOn?.();
      forward.http(incoming, response, { target: route.target, origin, onUnreachable });
    };
    if (slugOf(incoming) === undefined && siteOf(incoming) === undefined) {
      handle().catch(refuse); // a health check, or nothing of ours
      return;
    }
    const { run, passOn } = measure(incoming, response);
    run(() => { handle(passOn).catch(refuse); });
  });

  server.on("upgrade", (incoming, socket, head) => {
    webSockets.add(socket);
    socket.on("close", () => { webSockets.delete(socket); });
    socket.on("error", () => { socket.destroy(); });

    const refuse = (error: unknown) => {
      const refusal = toRefusal(error);
      logRefusal(incoming, refusal);
      const { status, message } = refusal;
      socket.end(
        `HTTP/1.1 ${String(status)} ${STATUS_CODES[status] ?? ""}\r\n` +
          "content-type: text/plain; charset=utf-8\r\n" +
          `content-length: ${String(Buffer.byteLength(message))}\r\nconnection: close\r\n\r\n${message}`,
        () => { socket.destroy(); },
      );
    };

    const handle = async () => {
      const { url = "", method, headers } = incoming;
      if (isUnsafePath(url) || url.startsWith(PREVIEW_RESERVED_PATH)) {
        throw new Refusal(400, "Invalid path.");
      }
      // Any other protocol, such as h2c, could carry requests past the checks above.
      if (method !== "GET" || headers.upgrade?.toLowerCase() !== "websocket") {
        throw new Refusal(400, "Only WebSocket upgrades are supported.");
      }
      const preview = await findPreview(incoming);
      const { route, origin } = preview;
      const until = await authorize(incoming, preview);
      if (socket.destroyed) return;

      const timer = setTimeout(() => { socket.destroy(); }, until.getTime() - Date.now());
      socket.on("close", () => { clearTimeout(timer); });
      forward.webSocket(incoming, socket, {
        target: route.target,
        origin,
        head,
        onUnreachable: (cause) => { refuse(unreachable(cause)); },
        onData: () => { reportActivity(route.sessionId); },
      });
    };
    handle().catch(refuse);
  });

  return {
    server,
    metrics: metrics.registry,
    async close() {
      const closed = new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
      for (const socket of webSockets) socket.destroy();
      const timer = setTimeout(() => { server.closeAllConnections(); }, CLOSE_TIMEOUT_MS);
      await closed;
      clearTimeout(timer);
    },
  };
}
