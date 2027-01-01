import { afterEach, expect, it } from "vitest";
import { createRegistry, hasToken, serveMetrics } from "../src/index.ts";
import { Counter } from "prom-client";

const token = "t".repeat(32);
const open: { close: () => Promise<void> }[] = [];
afterEach(() => Promise.all(open.splice(0).map((server) => server.close())));

async function serve() {
  const registry = createRegistry();
  new Counter({ name: "forge_test_total", help: "x", registers: [registry] }).inc(3);
  const server = await serveMetrics({ registry, host: "127.0.0.1", port: 0, token });
  open.push(server);
  const get = (path: string, authorization?: string) =>
    fetch(`http://127.0.0.1:${String(server.port)}${path}`, {
      headers: authorization === undefined ? {} : { authorization },
    });
  return { server, get };
}

it("serves metrics to whoever has the token", async () => {
  const { get } = await serve();
  const answer = await get("/metrics", `Bearer ${token}`);
  expect(answer.status).toBe(200);
  expect(answer.headers.get("content-type")).toMatch(/^text\/plain; version=0\.0\.4/);
  expect(await answer.text()).toContain("forge_test_total 3");
});

it.each([undefined, "", token, `Bearer ${token}x`, "Bearer "])("refuses %s", async (authorization) => {
  const { get } = await serve();
  const answer = await get("/metrics", authorization);
  expect(answer.status).toBe(401);
  expect(await answer.text()).not.toContain("forge_test_total");
});

it("has nothing else", async () => {
  const { get } = await serve();
  expect((await get("/", `Bearer ${token}`)).status).toBe(404);
});

it("closes at once, although Prometheus keeps its connection", async () => {
  const { get, server } = await serve();
  await (await get("/metrics", `Bearer ${token}`)).text();
  const start = Date.now();
  await server.close();
  expect(Date.now() - start).toBeLessThan(500);
});

it("registries do not share metrics, so that one process can hold several apps", () => {
  const options = { name: "forge_same_total", help: "x" };
  expect(() => {
    for (const registry of [createRegistry(), createRegistry()]) {
      new Counter({ ...options, registers: [registry] });
    }
  }).not.toThrow();
});

it("refuses an empty expected token even when the header matches", () => {
  expect(hasToken("Bearer ", "")).toBe(false);
});
