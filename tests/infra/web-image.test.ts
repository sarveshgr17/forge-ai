import { randomUUID } from "node:crypto";
import { type IncomingHttpHeaders, request } from "node:http";
import Docker from "dockerode";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const docker = new Docker();

/** Stands in for the API. It answers with what it got, and remembers who hung up. */
const STUB = `
  let aborted = 0;
  let stream;
  require("node:http").createServer((q, s) => {
    if (q.url === "/api/aborted") return s.end(String(aborted));
    if (q.url === "/api/next") {
      stream.write("event: two\\ndata: {}\\n\\n");
      return s.end();
    }
    if (q.url === "/api/stream") {
      stream = s;
      s.on("close", () => { if (!s.writableFinished) aborted++; });
      s.writeHead(200, { "content-type": "text/event-stream" });
      s.write("event: one\\ndata: {}\\n\\n");
      return;
    }
    let size = 0;
    q.on("data", (chunk) => { size += chunk.length; });
    q.on("end", () => {
      s.writeHead(200, {
        "content-type": "application/json",
        "set-cookie": "forge_refresh=x; Path=/api/auth; HttpOnly; Secure; SameSite=Lax",
      });
      s.end(JSON.stringify({ url: q.url, method: q.method, headers: q.headers, size }));
    });
  }).listen(3000);`;

const containers: Docker.Container[] = [];
let network: Docker.Network;
let port: number;

beforeAll(async () => {
  const name = `forge-test-web-${randomUUID()}`;
  network = await docker.createNetwork({ Name: name });
  const start = async (options: Docker.ContainerCreateOptions) => {
    const container = await docker.createContainer(options);
    containers.push(container);
    await container.start();
    return container;
  };
  await start({
    Image: "forge-sandbox:local",
    Cmd: ["node", "-e", STUB],
    HostConfig: { NetworkMode: name },
    NetworkingConfig: { EndpointsConfig: { [name]: { Aliases: ["api"] } } },
  });
  const web = await start({
    Image: "forge-web",
    ExposedPorts: { "8080/tcp": {} },
    // As in docker-compose.yml and infra/k8s.
    HostConfig: {
      NetworkMode: name, ReadonlyRootfs: true, CapDrop: ["ALL"], Tmpfs: { "/tmp": "" }, Init: true,
      PortBindings: { "8080/tcp": [{ HostIp: "127.0.0.1", HostPort: "" }] },
    },
  });
  const { NetworkSettings } = await web.inspect();
  port = Number(NetworkSettings.Ports["8080/tcp"]?.[0]?.HostPort);
  await vi.waitFor(async () => { expect((await send("/api/up")).status).toBe(200); }, { timeout: 15_000, interval: 100 });
}, 30_000);
afterAll(async () => {
  await Promise.all(containers.map((container) => container.remove({ force: true })));
  await network.remove();
}, 30_000);

interface Answer { status: number; headers: IncomingHttpHeaders; body: string }

/** Not `fetch`, which would tidy up the path. */
const send = (path: string, { headers = {}, method = "GET", body = "" } = {}): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const outgoing = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (chunk: string) => { text += chunk; });
      response.on("end", () => { resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }); });
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
const seenBy = async (...args: Parameters<typeof send>) =>
  JSON.parse((await send(...args)).body) as { url: string; method: string; headers: IncomingHttpHeaders; size: number };

it("serves the app for its own routes, and always checks for a new version", async () => {
  for (const path of ["/", "/projects/123", "/billing", "/apiary"]) {
    const answer = await send(path);
    expect(answer.status, path).toBe(200);
    expect(answer.body).toContain('<div id="root">');
    expect(answer.headers).toMatchObject({
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "content-security-policy": "frame-ancestors 'none'",
      "referrer-policy": "strict-origin-when-cross-origin",
    });
    expect(answer.headers.server).toBe("nginx"); // without the version
  }
});

it("lets browsers keep hashed files for good, compressed, and does not pass off the app as one", async () => {
  const script = /src="(\/assets\/[^"]+\.js)"/.exec((await send("/")).body)?.[1] ?? "";
  const answer = await send(script, { headers: { "accept-encoding": "gzip" } });
  expect(answer.status).toBe(200);
  expect(answer.headers).toMatchObject({
    "cache-control": "public, max-age=31536000, immutable", "content-encoding": "gzip",
  });
  const missing = await send("/assets/gone.js");
  expect(missing.status).toBe(404);
  expect(missing.headers["cache-control"]).toBeUndefined();
});

it("passes on /api with cookies, bodies and the address of the user", async () => {
  const body = "x".repeat(1_200_000); // more than the API takes, so that it is the API that says so
  const headers = { cookie: "forge_refresh=y", authorization: "Bearer t", origin: "http://localhost:5173" };
  const answer = await send("/api/projects?x=1", { method: "PUT", body, headers });
  const seen = JSON.parse(answer.body) as Awaited<ReturnType<typeof seenBy>>;
  expect(seen).toMatchObject({ url: "/api/projects?x=1", method: "PUT", size: body.length, headers });
  expect(seen.headers["x-forwarded-for"]).toMatch(/^[\d.]+$/);
  expect(answer.headers["set-cookie"]).toEqual([
    "forge_refresh=x; Path=/api/auth; HttpOnly; Secure; SameSite=Lax",
  ]);
  expect(answer.headers["cache-control"]).toBeUndefined();
});

it("adds the address that it sees behind one that a client made up", async () => {
  const { headers } = await seenBy("/api/x", { headers: { "x-forwarded-for": "1.2.3.4" } });
  expect(headers["x-forwarded-for"]).toMatch(/^1\.2\.3\.4, [\d.]+$/);
});

it("leaves unsafe paths as they are, so that the API can refuse them", async () => {
  for (const path of ["/api/%0e", "/api//x", "/api/a%2Fb", "/x/../api/y"]) {
    expect((await seenBy(path)).url).toBe(path);
  }
});

it("does not lead to anything but /api", async () => {
  for (const path of ["/metrics", "/ready", "/internal/sandboxes/reconcile"]) {
    expect((await send(path)).body, path).toContain('<div id="root">');
  }
});

it("refuses unsafe paths that lead out of /api, instead of answering with the app", async () => {
  const paths = [
    "/api/../metrics", "/api/%2e%2e/metrics", "/api/..%2fmetrics", "/api/%2E%2E%2Finternal", "/x/./y", "/x/..",
    "/%0e", "/x%00", "/x%5cy", "/x\\y", "/%252e%252e/x", "/assets/../index.html", "/assets/%2e%2e/index.html",
  ];
  for (const path of paths) {
    const answer = await send(path);
    expect(answer.status, path).toBe(400);
    expect(answer.body, path).not.toContain('<div id="root">');
  }
  // Dots that are part of a name, or behind the path, are harmless.
  for (const path of ["/x..y", "/...", "/projects/1?next=/../%2e%2e"]) {
    expect((await send(path)).status, path).toBe(200);
  }
});

it("passes on events as they come, and hangs up on the API when the browser does", async () => {
  const connection = new AbortController();
  const start = Date.now();
  const response = await fetch(`http://127.0.0.1:${String(port)}/api/stream`, { signal: connection.signal });
  const reader = response.body?.getReader();
  const next = async () => new TextDecoder().decode((await reader?.read())?.value as Uint8Array | undefined);
  expect(await next()).toBe("event: one\ndata: {}\n\n");
  // Later ones too, while the response goes on.
  await send("/api/next");
  expect(await next()).toBe("event: two\ndata: {}\n\n");
  expect(Date.now() - start).toBeLessThan(1000);
  expect((await send("/api/aborted")).body).toBe("0");
  connection.abort();
  await vi.waitFor(async () => { expect((await send("/api/aborted")).body).toBe("1"); }, 3000);
});

it("answers like the API when the API is down, and soon finds it at a new address", async () => {
  const [api] = containers;
  const addressOf = async (container?: Docker.Container) =>
    Object.values((await container?.inspect())?.NetworkSettings.Networks ?? {})[0]?.IPAddress;
  const before = await addressOf(api);
  await api?.stop({ t: 0 });
  const down = await send("/api/x");
  expect(down.status).toBe(503);
  expect(JSON.parse(down.body)).toMatchObject({ error: { code: "SERVICE_UNAVAILABLE" } });

  // Something else takes the old address, and Nginx has time to notice that the name is gone.
  const { id } = await network.inspect().then(({ Id }: { Id: string }) => ({ id: Id }));
  const other = await docker.createContainer({
    Image: "forge-sandbox:local", HostConfig: { NetworkMode: id },
  });
  containers.push(other);
  await other.start();
  await new Promise((resolve) => { setTimeout(resolve, 7000); });
  await api?.start();
  expect(await addressOf(api)).not.toBe(before);
  await vi.waitFor(async () => { expect((await send("/api/x")).status).toBe(200); }, { timeout: 8000, interval: 250 });
}, 40_000);
