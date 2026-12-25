import type { Socket } from "node:net";
import type { FastifyInstance } from "fastify";

const SWEEP_EVERY_MS = 250;

/**
 * Makes `app.close()` finish. It waits for requests in progress, for at most `timeoutMs`, but
 * not for two kinds of connection that Node would wait for, for a minute or more:
 * - Those on which nothing was ever sent. Browsers open them in advance, and `fetch` does so
 *   after an aborted request. Node does not count them as idle.
 * - Those whose last request ended after closing began, such as a stream that we ended. They
 *   stay open for another request, and Node closes the idle ones only once, at the start.
 *
 * Must be registered before any other `preClose` hook, so that the time limit covers them all.
 */
export function registerDrain(app: FastifyInstance, timeoutMs: number): void {
  const openedAt = new Map<Socket, number>();
  app.server.on("connection", (socket: Socket) => {
    openedAt.set(socket, Date.now());
    socket.once("close", () => { openedAt.delete(socket); });
  });

  let sweep: NodeJS.Timeout | undefined;
  let limit: NodeJS.Timeout | undefined;
  app.addHook("preClose", (done) => {
    sweep = setInterval(() => {
      app.server.closeIdleConnections();
      // Not the newest, which may be about to send a request.
      const before = Date.now() - SWEEP_EVERY_MS;
      for (const [socket, at] of openedAt) if (socket.bytesRead === 0 && at <= before) socket.destroy();
    }, SWEEP_EVERY_MS);
    limit = setTimeout(() => {
      app.log.warn({ connections: openedAt.size }, "Closing connections that are still in use");
      app.server.closeAllConnections();
    }, timeoutMs);
    done();
  });
  // Runs once the server has closed.
  app.addHook("onClose", (_instance, done) => {
    clearInterval(sweep);
    clearTimeout(limit);
    done();
  });
}
