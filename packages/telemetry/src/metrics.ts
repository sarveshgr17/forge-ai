import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { collectDefaultMetrics, Registry } from "prom-client";

/** One for each app, not prom-client's global one: tests run several apps in a process. */
export const createRegistry = (): Registry => new Registry();

/** Memory, CPU, event loop and garbage collection. Once per process. */
export function collectProcessMetrics(registry: Registry): void {
  collectDefaultMetrics({ register: registry });
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Checks an Authorization header, in a time that does not depend on it. */
export function hasToken(authorization: string | undefined, token: string): boolean {
  return token.length > 0 && timingSafeEqual(digest(authorization ?? ""), digest(`Bearer ${token}`));
}

export interface MetricsServer {
  port: number;
  close: () => Promise<void>;
}

/**
 * A listener for Prometheus alone, on a port that is never published. It asks for a token too,
 * because sandboxes share a network with the preview proxy, and so reach all of its ports.
 */
export async function serveMetrics({
  registry,
  host,
  port,
  token,
}: {
  registry: Registry;
  host: string;
  port: number;
  token: string;
}): Promise<MetricsServer> {
  const server = createServer((request, response) => {
    if (!hasToken(request.headers.authorization, token)) {
      response.writeHead(401).end();
      return;
    }
    if (request.method !== "GET" || request.url !== "/metrics") {
      response.writeHead(404).end();
      return;
    }
    registry.metrics().then(
      (body) => { response.writeHead(200, { "content-type": registry.contentType }).end(body); },
      () => { response.writeHead(500).end(); },
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise((resolve) => {
        server.close(() => { resolve(); });
        server.closeAllConnections();
      }),
  };
}
