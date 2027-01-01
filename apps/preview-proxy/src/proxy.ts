import {
  Agent,
  type ClientRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  request,
  type ServerResponse,
  STATUS_CODES,
} from "node:http";
import { type Duplex, pipeline, Transform } from "node:stream";
import type { Cookies } from "./cookie.ts";

/** Until the app has sent the head of its answer. What follows may take any time. */
const ANSWER_TIMEOUT_MS = 60_000;

/** About one connection, not about the request (RFC 9110, 7.6.1). */
const HOP_BY_HOP = [
  "connection", "expect", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade",
];
/** Where the user is, which is none of the app's business. */
const ABOUT_THE_USER = [
  "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-port", "x-forwarded-proto",
  "x-real-ip", "cf-connecting-ip", "true-client-ip",
];

// A new connection each time. A reused one could be closed by the app just as we write to it.
const agent = new Agent({ keepAlive: false });

export interface Forwarder {
  http: (incoming: IncomingMessage, response: ServerResponse, to: Destination) => void;
  /** `onData` runs when the browser sends something. */
  webSocket: (
    incoming: IncomingMessage,
    socket: Duplex,
    to: Destination & { head: Buffer; onData: () => void },
  ) => void;
}

export interface Destination {
  /** From Redis, never from the request. */
  target: string;
  /** What the browser sees. */
  origin: string;
  /** Called when the app cannot be reached, if nothing has been sent to the browser yet. */
  onUnreachable: (error: unknown) => void;
}

export function createForwarder(cookies: Cookies): Forwarder {
  function toApp(incoming: IncomingMessage, { target, origin }: Destination): OutgoingHttpHeaders {
    const { protocol, host } = new URL(origin);
    const headers: OutgoingHttpHeaders = { ...incoming.headers };
    for (const name of [...HOP_BY_HOP, ...ABOUT_THE_USER, "cookie"]) Reflect.deleteProperty(headers, name);
    const cookie = cookies.strip(incoming.headers.cookie);
    if (cookie !== undefined) headers.cookie = cookie;
    headers.host = new URL(target).host; // the only name that Vite accepts (D50)
    headers["x-forwarded-host"] = host;
    headers["x-forwarded-proto"] = protocol.slice(0, -1);
    // Node adds no framing of its own to, say, a GET, and the body would pass for a request.
    if (incoming.headers["transfer-encoding"] !== undefined) headers["transfer-encoding"] = "chunked";
    return headers;
  }

  function toBrowser(answer: IncomingHttpHeaders, { target }: Destination): OutgoingHttpHeaders {
    const headers: OutgoingHttpHeaders = { ...answer };
    for (const name of HOP_BY_HOP) Reflect.deleteProperty(headers, name);
    if (answer["set-cookie"]) headers["set-cookie"] = cookies.confine(answer["set-cookie"]);
    const { location } = answer;
    if (location !== undefined && URL.parse(location)?.origin === new URL(target).origin) {
      const { pathname, search, hash } = new URL(location);
      headers.location = pathname + search + hash;
    }
    return headers;
  }

  function send(incoming: IncomingMessage, to: Destination, extra: OutgoingHttpHeaders = {}): ClientRequest {
    const { hostname: host, port } = new URL(to.target);
    const { method, url: path } = incoming;
    const headers = { ...toApp(incoming, to), ...extra };
    const outgoing = request({ host, port, method, path, headers, agent });
    const timer = setTimeout(() => { outgoing.destroy(new Error("The app did not answer in time")); }, ANSWER_TIMEOUT_MS);
    const stop = () => { clearTimeout(timer); };
    outgoing.once("response", stop).once("upgrade", stop).once("close", stop);
    return outgoing;
  }

  return {
    http(incoming, response, to) {
      const outgoing = send(incoming, to);
      const fail = (error: unknown) => {
        if (response.headersSent) response.destroy();
        else if (!response.destroyed) to.onUnreachable(error);
      };
      outgoing.on("error", fail);
      outgoing.on("response", (answer) => {
        try {
          response.writeHead(answer.statusCode ?? 502, toBrowser(answer.headers, to));
        } catch (error) {
          outgoing.destroy();
          fail(error);
          return;
        }
        response.flushHeaders(); // for streams that start with a pause
        pipeline(answer, response, () => undefined); // an error has closed both
      });
      // Also after a complete answer, when there is nothing left to destroy.
      response.on("close", () => { outgoing.destroy(); });
      incoming.pipe(outgoing);
    },

    webSocket(incoming, socket, to) {
      const outgoing = send(incoming, to, { connection: "Upgrade", upgrade: "websocket" });
      const abort = () => { outgoing.destroy(); };
      socket.once("close", abort);

      let replied = false;
      const writeHead = (answer: IncomingMessage, headers: OutgoingHttpHeaders) => {
        replied = true;
        const status = answer.statusCode ?? 502;
        const lines = Object.entries(headers).flatMap(([name, value]) =>
          [value ?? []].flat().map((one) => `${name}: ${String(one)}\r\n`),
        );
        const start = `HTTP/1.1 ${String(status)} ${STATUS_CODES[status] ?? ""}\r\n`;
        socket.write(`${start}${lines.join("")}\r\n`, "latin1");
      };

      outgoing.on("error", (error) => {
        if (replied) {
          if (!socket.destroyed) socket.destroy();
        } else if (!socket.destroyed) {
          to.onUnreachable(error);
        }
      });
      outgoing.on("response", (answer) => {
        if (replied || socket.destroyed) {
          answer.destroy();
          return;
        }
        writeHead(answer, { ...toBrowser(answer.headers, to), connection: "close" });
        pipeline(answer, socket, () => undefined);
      });
      outgoing.on("upgrade", (answer, upstream, upstreamHead) => {
        socket.off("close", abort);
        if (replied || socket.destroyed) {
          upstream.destroy();
          return;
        }
        const headers = toBrowser(answer.headers, to);
        writeHead(answer, { ...headers, connection: "Upgrade", upgrade: "websocket" });
        if (upstreamHead.length > 0) socket.write(upstreamHead);
        if (to.head.length > 0) upstream.write(to.head);
        const done = () => {
          socket.destroy();
          upstream.destroy();
        };
        const trackActivity = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            to.onData();
            callback(null, chunk);
          },
        });
        // Two chained pipelines preserve backpressure instead of forcing flowing mode with socket.on("data").
        pipeline(socket, trackActivity, upstream, done);
        pipeline(upstream, socket, done);
      });
      outgoing.end();
    },
  };
}
