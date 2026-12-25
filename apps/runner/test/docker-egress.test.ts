import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDockerHarness, docker, runOn } from "./docker.ts";
import { APP, newSpec } from "./provider-contract.ts";

const { provider, exec, containerOf } = createDockerHarness();
const spec = newSpec();
const neighbour = newSpec();

/** Prints "open" for each address that accepts a connection, and otherwise why not. */
const CONNECT = `
  const net = require("node:net");
  Promise.all(process.argv.slice(1).map((address) => new Promise((resolve) => {
    const at = address.lastIndexOf(":");
    const socket = net.connect({ host: address.slice(0, at), port: Number(address.slice(at + 1)) });
    const done = (result) => { socket.destroy(); resolve([address, result]); };
    socket.setTimeout(3000, () => done("timeout"));
    socket.once("connect", () => done("open"));
    socket.once("error", (error) => done(error.code));
  }))).then((all) => console.log(JSON.stringify(Object.fromEntries(all))));`;

/** Asks the egress proxy for a tunnel, and prints the status of each answer. */
const TUNNEL = `
  const http = require("node:http");
  Promise.all(process.argv.slice(1).map((path) => new Promise((resolve) => {
    const request = http.request({ host: "egress-proxy", port: 3128, method: "CONNECT", path });
    request.once("connect", (response, socket) => { socket.destroy(); resolve([path, response.statusCode]); });
    request.once("error", (error) => resolve([path, error.code]));
    request.end();
  }))).then((all) => console.log(JSON.stringify(Object.fromEntries(all))));`;

type Results = Record<string, string | number>;

async function probe(script: string, targets: string[]): Promise<Results> {
  const { output } = await exec(spec.sessionId, ["node", "-e", script, "--", ...targets]);
  return JSON.parse(output) as Results;
}

const each = (targets: string[], result: string | number) =>
  Object.fromEntries(targets.map((target) => [target, result]));

/** The addresses of this project's own services, which are up during the tests. */
async function serviceAddresses(): Promise<{ address: string; network: string }[]> {
  const ports: Record<string, number> = { postgres: 5432, redis: 6379, rustfs: 9000 };
  const containers = await docker.listContainers({
    filters: { label: ["com.docker.compose.project=forge-ai"] },
  });
  return containers.flatMap(({ Labels, NetworkSettings }) => {
    const port = ports[Labels["com.docker.compose.service"] ?? ""];
    if (port === undefined) return [];
    return Object.entries(NetworkSettings.Networks).map(([network, { IPAddress }]) => ({
      address: `${IPAddress}:${String(port)}`,
      network,
    }));
  });
}

beforeAll(async () => {
  await Promise.all([provider.create(spec), provider.create(neighbour)]);
  await provider.sync(neighbour.sessionId, { files: APP, deleted: [] });
  await provider.start(neighbour.sessionId);
  await provider.waitUntilReady(neighbour.sessionId);
});
afterAll(() =>
  Promise.all([provider.destroy(spec.sessionId), provider.destroy(neighbour.sessionId)]),
);

describe("a sandbox cannot connect to", () => {
  it("cloud metadata services", async () => {
    const targets = ["169.254.169.254:80", "169.254.170.2:80", "100.100.100.200:80"];
    const results = await probe(CONNECT, targets);
    // No route at all, rather than merely nobody answering here.
    expect(results).toEqual(each(targets, "ENETUNREACH"));
  });

  it("private networks", async () => {
    const targets = ["10.0.0.1", "172.17.0.1", "172.31.255.254", "192.168.0.1", "100.64.0.1", "169.254.1.1"];
    const addresses = targets.map((host) => `${host}:443`);
    expect(await probe(CONNECT, addresses)).toEqual(each(addresses, "ENETUNREACH"));
  });

  it("the internet", async () => {
    const targets = ["1.1.1.1:443", "8.8.8.8:53"];
    expect(await probe(CONNECT, targets)).toEqual(each(targets, "ENETUNREACH"));
  });

  it("Postgres, Redis and object storage, although others on their network can", async () => {
    const services = await serviceAddresses();
    expect(services).toHaveLength(3);
    for (const { address, network } of services) {
      // Without this, a wrong address would look like a blocked one.
      const { output } = await runOn(network, CONNECT, [address]);
      expect(JSON.parse(output)).toEqual({ [address]: "open" });
    }
    const addresses = services.map(({ address }) => address);
    expect(await probe(CONNECT, addresses)).toEqual(each(addresses, "ENETUNREACH"));
  });

  it("another sandbox", async () => {
    const { NetworkSettings } = await containerOf(neighbour.sessionId).inspect();
    const [network] = Object.entries(NetworkSettings.Networks);
    if (!network) throw new Error("The neighbour has no network");
    const address = `${network[1].IPAddress}:5173`;
    expect(JSON.parse((await runOn(network[0], CONNECT, [address])).output)).toEqual({ [address]: "open" });
    expect(await probe(CONNECT, [address])).toEqual({ [address]: "ENETUNREACH" });
  });

  it("the Docker host, which has no address on the sandbox's network", async () => {
    const { NetworkSettings } = await containerOf(spec.sessionId).inspect();
    const [name] = Object.keys(NetworkSettings.Networks);
    const network = await docker.getNetwork(name ?? "").inspect();
    const containers = Object.values(network.Containers ?? {}).map((container) => container.IPv4Address);
    const addresses = containers.map((address) => address.replace(/\/.*/, ""));
    expect(addresses).toHaveLength(2); // this sandbox and the egress proxy

    // Whoever has an address answers, if only with a refusal. A gateway would have the first.
    const prefix = addresses[0]?.replace(/\.\d+$/, "") ?? "";
    const targets = Array.from({ length: 6 }, (_, i) => `${prefix}.${String(i + 1)}:9`);
    const results = await probe(CONNECT, targets);
    const answering = targets.filter((target) => /open|REFUSED/.test(String(results[target])));
    expect(answering.sort()).toEqual(addresses.map((address) => `${address}:9`).sort());
  });

  it("anything by IPv6", async () => {
    const targets = ["2606:4700:4700::1111:443", "fd00:ec2::254:80", "fe80::1:80"];
    expect(Object.values(await probe(CONNECT, targets))).not.toContain("open");
  });
});

it("a sandbox cannot resolve names of the outside world or of our services", async () => {
  const names = ["example.com", "metadata.google.internal", "host.docker.internal", "postgres", "redis"];
  const results = await probe(CONNECT, names.map((name) => `${name}:80`));
  for (const result of Object.values(results)) expect(result).toMatch(/^(EAI_AGAIN|ENOTFOUND)$/);
});

describe("the egress proxy", () => {
  it("opens tunnels to the npm registry", async () => {
    expect(await probe(TUNNEL, ["registry.npmjs.org:443"])).toEqual({ "registry.npmjs.org:443": 200 });
  });

  it("refuses everything else, metadata and private addresses included", async () => {
    const services = await serviceAddresses();
    const targets = [
      "169.254.169.254:80", "169.254.169.254:443", "100.100.100.200:443", "metadata.google.internal:443",
      "10.0.0.1:443", "192.168.0.1:443", "172.17.0.1:443", "127.0.0.1:3128", "localhost:3128",
      "example.com:443", "github.com:443", "npmjs.org:443", "registry.npmjs.org.example.com:443",
      "registry.npmjs.org:80", "registry.npmjs.org:22",
      ...services.map(({ address }) => address),
    ];
    expect(await probe(TUNNEL, targets)).toEqual(each(targets, 403));
  });
});
