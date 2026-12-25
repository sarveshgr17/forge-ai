import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { connect as connectTcp } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { newSlug, originOf, outcomeOf, signTicket, startProxy } from "./helpers.ts";

describe("HTTP", () => {
  it("passes method, path, query, headers and body on, and the answer back", async () => {
    let received = "";
    const { send, signIn, seen } = await startProxy({
      handler: (incoming, response) => {
        incoming.on("data", (chunk: Buffer) => (received += chunk.toString()));
        incoming.on("end", () => {
          response.writeHead(418, { "x-app": "yes", "content-type": "text/x-tea" }).end("teapot");
        });
      },
    });
    const answer = await send("/api/a%20b?x=1&y=%2F..", {
      method: "PATCH",
      headers: { cookie: await signIn(), "x-custom": "1", authorization: "Bearer app" },
      body: "payload",
    });
    expect(answer).toMatchObject({
      status: 418,
      body: "teapot",
      headers: { "x-app": "yes", "content-type": "text/x-tea" },
    });
    expect(received).toBe("payload");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "PATCH", url: "/api/a%20b?x=1&y=%2F.." });
    expect(seen[0]?.headers).toMatchObject({ "x-custom": "1", authorization: "Bearer app" });
  });

  it("never lets the app see the preview cookie, but does pass on the app's own", async () => {
    const { send, signIn, seen } = await startProxy();
    const cookie = await signIn();
    await send("/", { headers: { cookie: `theme=dark; ${cookie}; lang=en` } });
    await send("/", { headers: { cookie } });
    expect(seen[0]?.headers.cookie).toBe("theme=dark; lang=en");
    expect(seen[1]?.headers.cookie).toBeUndefined();
    const everything = JSON.stringify(seen.map(({ rawHeaders, url }) => [rawHeaders, url]));
    expect(everything).not.toContain("forge_preview");
    expect(everything).not.toContain(cookie.split("=")[1]);
  });

  it("does not let the app replace the preview cookie, or set one for other previews", async () => {
    const { send, signIn } = await startProxy({
      handler: (_incoming, response) => {
        response.setHeader("set-cookie", [
          "forge_preview=evil; Path=/",
          " __Host-forge_preview = evil; Secure",
          "app=1; Path=/; Domain=preview.localhost; HttpOnly",
          "plain=2",
        ]);
        response.end();
      },
    });
    const { headers } = await send("/", { headers: { cookie: await signIn() } });
    expect(headers["set-cookie"]).toEqual(["app=1; Path=/; HttpOnly", "plain=2"]);
  });

  it("uses the sandbox's own host name, and does not say who is asking", async () => {
    const { send, signIn, seen, target, slug } = await startProxy();
    const headers = {
      cookie: await signIn(),
      "x-forwarded-for": "203.0.113.7",
      "x-real-ip": "203.0.113.7",
      forwarded: "for=203.0.113.7",
      "x-forwarded-host": "evil.test",
    };
    await send("/", { headers });
    expect(seen[0]?.headers).toMatchObject({
      host: new URL(target).host,
      "x-forwarded-host": new URL(originOf(slug)).host,
      "x-forwarded-proto": "http",
    });
    expect(JSON.stringify(seen[0]?.rawHeaders)).not.toMatch(/203\.0\.113\.7|evil/);
  });

  it("turns a redirect to the sandbox's own address into one that the browser can follow", async () => {
    const { send, signIn } = await startProxy({
      handler: ({ headers, url }, response) => {
        const location = url === "/in" ? `http://${String(headers.host)}/x?y=1` : "https://example.com/";
        response.writeHead(302, { location }).end();
      },
    });
    const cookie = await signIn();
    expect((await send("/in", { headers: { cookie } })).headers.location).toBe("/x?y=1");
    expect((await send("/out", { headers: { cookie } })).headers.location).toBe("https://example.com/");
  });

  it("streams, rather than waiting for the end", async () => {
    let finish = () => {};
    const { port, slug, signIn } = await startProxy({
      handler: (_incoming, response) => {
        response.write("first");
        finish = () => { response.end("last"); };
      },
    });
    const headers = { host: new URL(originOf(slug)).host, cookie: await signIn() };
    const outgoing = request({ host: "127.0.0.1", port, headers, agent: false }).end();
    const [response] = (await once(outgoing, "response")) as [NodeJS.ReadableStream];
    const [chunk] = (await once(response, "data")) as [Buffer];
    expect(chunk.toString()).toBe("first");
    finish();
    await once(response, "end");
  });

  it("frames a chunked body the same way, whatever the method", async () => {
    const bodies: string[] = [];
    const { send, signIn, seen } = await startProxy({
      handler: (incoming, response) => {
        let body = "";
        incoming.on("data", (chunk: Buffer) => (body += chunk.toString()));
        incoming.on("end", () => {
          bodies.push(body);
          response.end();
        });
      },
    });
    const cookie = await signIn();
    const smuggled = "GET /smuggled HTTP/1.1\r\nhost: x\r\n\r\n";
    for (const method of ["GET", "DELETE", "POST"]) {
      const headers = { cookie, "transfer-encoding": "chunked" };
      expect((await send("/", { method, headers, body: smuggled })).status).toBe(200);
    }
    expect(bodies).toEqual([smuggled, smuggled, smuggled]);
    expect(seen.map(({ url }) => url)).toEqual(["/", "/", "/"]);
  });

  it("answers 502 when the app is gone, or answers with nonsense", async () => {
    const { send, signIn, addRoute } = await startProxy({
      handler: ({ socket }) => { socket.end("nonsense\r\n\r\n"); },
    });
    expect((await send("/", { headers: { cookie: await signIn() } })).status).toBe(502);
    const gone = await addRoute({ target: "http://127.0.0.1:1" });
    const { host } = new URL(originOf(gone.slug));
    const answer = await send("/", { host, headers: { cookie: await signIn(gone.slug) } });
    expect(answer.status).toBe(502);
    expect(answer.body).not.toContain("127.0.0.1");
  });

  it("hangs up on the app when the browser goes away", async () => {
    const closed = vi.fn();
    const { port, slug, signIn, seen } = await startProxy({
      handler: (_incoming, response) => { response.on("close", closed); },
    });
    const headers = { host: new URL(originOf(slug)).host, cookie: await signIn() };
    const outgoing = request({ host: "127.0.0.1", port, headers, agent: false });
    outgoing.on("error", () => undefined);
    outgoing.end();
    await vi.waitFor(() => { expect(seen).toHaveLength(1); });
    outgoing.destroy();
    await vi.waitFor(() => { expect(closed).toHaveBeenCalled(); });
  });
});

describe("which sandbox", () => {
  it("comes from Redis by the slug, never from the request", async () => {
    const { send, signIn, seen, port } = await startProxy();
    const cookie = await signIn();
    const attempts = ["/?target=http://127.0.0.1:1", "//127.0.0.1:1/"];
    for (const path of attempts) {
      expect((await send(path, { headers: { cookie, "x-target": "http://127.0.0.1:1" } })).status).toBe(200);
    }
    expect(seen.map(({ url }) => url)).toEqual(attempts);
    const absolute = await send(`http://127.0.0.1:${String(port)}/`, { headers: { cookie } });
    expect(absolute.status).toBe(400);
  });

  it("is 404 for a slug that is unknown, over or malformed, and for other hosts", async () => {
    const { send, signIn, addRoute, slug } = await startProxy();
    const ending = await addRoute({ ttlMs: 300 });
    const cookie = await signIn(ending.slug);
    const { host } = new URL(originOf(ending.slug));
    expect((await send("/", { host, headers: { cookie } })).status).toBe(200);
    await vi.waitFor(async () => {
      expect((await send("/", { host, headers: { cookie } })).status).toBe(404);
    });
    const hosts = [
      `${newSlug()}.preview.localhost`, "short.preview.localhost", `x.${slug}.preview.localhost`,
      "preview.localhost", `${slug}.evil.test`, `${slug}.preview.localhost.evil.test`, "localhost",
    ];
    for (const other of hosts) expect((await send("/", { host: other })).status, other).toBe(404);
  });

  it("does not depend on the case of the host, or on its port", async () => {
    const { send, signIn, slug } = await startProxy();
    const headers = { cookie: await signIn() };
    expect((await send("/", { host: `${slug.toUpperCase()}.Preview.Localhost`, headers })).status).toBe(200);
    expect((await send("/", { host: `${slug}.preview.localhost:9999`, headers })).status).toBe(200);
  });

  it("answers 503 when Redis is down, and has a health check that notices", async () => {
    const { send, signIn, redis } = await startProxy();
    const headers = { cookie: await signIn() };
    const host = "127.0.0.1";
    expect((await send("/ready", { host })).status).toBe(200);
    redis.disconnect();
    expect((await send("/", { headers })).status).toBe(503);
    expect((await send("/ready", { host })).status).toBe(503);
    expect((await send("/health", { host })).status).toBe(200);
  });
});

describe("requests that are refused", () => {
  it("traversal, before anything else is looked at", async () => {
    const { send, seen } = await startProxy();
    const paths = [
      "/../x", "/a/..", "/a/./b", "/%2e%2e/x", "/.%2E/x", "/..%2fx", "/a%2f..%2fx", "/..%5cx",
      "/a\\b", "/%0e", "/a%00", "/%7f",
    ];
    for (const path of paths) {
      expect((await send(path)).status, path).toBe(400);
      expect((await send(path, { host: "localhost" })).status, path).toBe(400);
    }
    expect(seen).toEqual([]);
  });

  it("the names that Vite uses are not traversal", async () => {
    const { send, signIn } = await startProxy();
    const headers = { cookie: await signIn() };
    const paths = ["/@id/__x00__react", "/@fs/workspace/a..b.ts", "/node_modules/.vite/deps/react.js?v=1", "/50%25"];
    for (const path of paths) expect((await send(path, { headers })).status, path).toBe(200);
  });

  it("the proxy's own paths never reach the app", async () => {
    const { send, signIn, seen } = await startProxy();
    const headers = { cookie: await signIn() };
    expect((await send("/__forge/nope", { headers })).status).toBe(404);
    expect((await send("/__forge/open", { method: "POST", headers })).status).toBe(404);
    expect(seen).toEqual([]);
  });

  it("those that another site makes with the user's cookie", async () => {
    const { send, signIn, slug, seen, connect } = await startProxy();
    const cookie = await signIn();
    for (const origin of [originOf(newSlug()), "https://evil.test", "null"]) {
      const headers = { cookie, origin };
      expect((await send("/", { method: "POST", headers })).status, origin).toBe(403);
      expect(await outcomeOf(connect("/", headers))).toBe(403);
    }
    expect(seen).toEqual([]);
    const own = { cookie, origin: originOf(slug) };
    expect((await send("/", { method: "POST", headers: own })).status).toBe(200);
    expect(await outcomeOf(connect("/", own))).toBe("open");
  });
});

describe("WebSocket", () => {
  it("passes messages both ways, with the subprotocol that Vite uses", async () => {
    const { connect, signIn, seen, slug, target } = await startProxy();
    const headers = { cookie: `a=1; ${await signIn()}`, origin: originOf(slug) };
    const ws = connect("/?token=abc", headers, ["vite-hmr"]);
    expect(await outcomeOf(ws)).toBe("open");
    expect(ws.protocol).toBe("vite-hmr");

    const big = randomBytes(300_000);
    ws.send("hi");
    expect(String((await once(ws, "message"))[0])).toBe("hi");
    ws.send(big);
    expect(big.equals((await once(ws, "message"))[0] as Buffer)).toBe(true);

    expect(seen[0]?.url).toBe("/?token=abc");
    expect(seen[0]?.headers).toMatchObject({ cookie: "a=1", host: new URL(target).host });
    expect(JSON.stringify(seen[0]?.rawHeaders)).not.toContain("forge_preview");
  });

  it("needs a cookie for this preview, and a preview", async () => {
    const { connect, signIn, addRoute, seen } = await startProxy();
    const other = await addRoute();
    expect(await outcomeOf(connect("/", {}))).toBe(401);
    expect(await outcomeOf(connect("/", { cookie: await signIn(other.slug) }))).toBe(401);
    const { host } = new URL(originOf(newSlug()));
    expect(await outcomeOf(connect("/", { host, cookie: await signIn() }))).toBe(404);
    expect(await outcomeOf(connect("/a%00", { cookie: await signIn() }))).toBe(400);
    expect(seen).toEqual([]);
  });

  it("passes on a refusal by the app, and answers 502 when it is gone", async () => {
    const { connect, signIn, sockets, addRoute } = await startProxy();
    sockets.shouldHandle = () => false; // `ws` then answers 400
    expect(await outcomeOf(connect("/", { cookie: await signIn() }))).toBe(400);
    const gone = await addRoute({ target: "http://127.0.0.1:1" });
    const { host } = new URL(originOf(gone.slug));
    expect(await outcomeOf(connect("/", { host, cookie: await signIn(gone.slug) }))).toBe(502);
  });

  it("closes each side when the other one goes", async () => {
    const { connect, signIn, sockets } = await startProxy();
    const cookie = await signIn();
    const upstreamSocket = async () => {
      const waiting = once(sockets, "connection");
      const ws = connect("/", { cookie });
      sockets.once("headers", (_headers, incoming) => { sockets.emit("connection", incoming.socket); });
      const [socket] = (await waiting) as [NodeJS.EventEmitter & { destroy: () => void }];
      await outcomeOf(ws);
      return { ws, socket };
    };
    const one = await upstreamSocket();
    const upstreamClosed = once(one.socket, "close");
    one.ws.terminate();
    await upstreamClosed;

    const two = await upstreamSocket();
    const clientClosed = once(two.ws, "close");
    two.socket.destroy();
    await clientClosed;
  });

  it("does not let any other protocol through", async () => {
    const { port, slug, signIn, seen } = await startProxy();
    const { host } = new URL(originOf(slug));
    const socket = connectTcp(port, "127.0.0.1");
    socket.write(
      `GET / HTTP/1.1\r\nhost: ${host}\r\ncookie: ${await signIn()}\r\nconnection: Upgrade\r\nupgrade: h2c\r\n\r\n`,
    );
    const [data] = (await once(socket, "data")) as [Buffer];
    expect(data.toString()).toMatch(/^HTTP\/1\.1 400 /);
    socket.destroy();
    expect(seen).toEqual([]);
  });

  it("ends when the server shuts down", async () => {
    const { connect, signIn, proxy } = await startProxy();
    const ws = connect("/", { cookie: await signIn() });
    await outcomeOf(ws);
    const closed = once(ws, "close");
    await proxy.close();
    await closed;
  });
});

it("a connection does not outlive the cookie that opened it", async () => {
  const { createCookies } = await import("../src/cookie.ts");
  const { env } = await import("./helpers.ts");
  const { connect, slug } = await startProxy();
  const cookies = createCookies({ secret: env.PREVIEW_SECRET, baseUrl: env.PREVIEW_URL });
  const almostOver = new Date(Date.now() - 3_600_000 + 2500);
  const userId = "0193f0e0-7c00-7000-8000-000000000000";
  const [cookie = ""] = (await cookies.issue({ slug, userId }, almostOver)).split(";", 1);
  const ws = connect("/", { cookie });
  expect(await outcomeOf(ws)).toBe("open");
  await once(ws, "close");
});

it("a ticket in the address never reaches the app", async () => {
  const { open, slug, seen } = await startProxy();
  await open(await signTicket(slug));
  await open("bad");
  expect(seen).toEqual([]);
});
