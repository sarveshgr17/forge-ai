import { once } from "node:events";
import { PassThrough, type Readable } from "node:stream";

const PING_EVERY_MS = 15_000;

export interface EventWriter<Event> {
  /** The body of the response. */
  stream: Readable;
  /** Resolves when the client has room for more. Does nothing once the client is gone. */
  send: (event: Event) => Promise<void>;
  end: () => void;
}

/**
 * Server-sent events with a heartbeat, so that proxies do not close a quiet connection.
 * Once `signal` aborts, nothing waits for a slow client any more.
 */
export function openEventStream<Event extends { event: string; data: unknown }>(
  signal: AbortSignal,
): EventWriter<Event> {
  const stream = new PassThrough();
  const isOpen = () => !stream.destroyed && !stream.writableEnded;
  const ping = setInterval(() => {
    if (isOpen()) stream.write(": ping\n\n");
  }, PING_EVERY_MS);
  stream.once("close", () => { clearInterval(ping); });
  stream.write(": open\n\n"); // sends the headers now, not with the first event

  return {
    stream,
    async send({ event, data }) {
      if (!isOpen()) return;
      // JSON has no raw line breaks, so the data always fits on one line.
      const hasRoom = stream.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      if (!hasRoom) await once(stream, "drain", { signal }).catch(() => undefined);
    },
    end() {
      clearInterval(ping);
      stream.end();
    },
  };
}
