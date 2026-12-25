import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createK8sHarness, kubectl } from "./k8s.ts";
import { APP, newSpec } from "./provider-contract.ts";

const { provider, exec, execAs, sandboxNamespace } = createK8sHarness();
const spec = newSpec();
const neighbour = newSpec();

/**
 * Prints "open" for each address that accepts a connection, and otherwise why not. The time is
 * enough for a few attempts, because the kernel limits how often it sends refusals.
 */
const CONNECT = `
  const net = require("node:net");
  Promise.all(process.argv.slice(1).map((address) => new Promise((resolve) => {
    const at = address.lastIndexOf(":");
    const socket = net.connect({ host: address.slice(0, at), port: Number(address.slice(at + 1)) });
    const done = (result) => { socket.destroy(); resolve([address, result]); };
    socket.setTimeout(10000, () => done("timeout"));
    socket.once("connect", () => done("open"));
    socket.once("error", (error) => done(error.code));
  }))).then((all) => console.log(JSON.stringify(Object.fromEntries(all))));`;

const command = (targets: string[]) => ["node", "-e", CONNECT, "--", ...targets];
const parse = ({ output }: { output: string }) => JSON.parse(output) as Record<string, string>;
const fromSandbox = async (targets: string[]) => parse(await exec(spec.sessionId, command(targets)));
const fromOutside = async (targets: string[], pod: "stranger" | "preview-proxy" = "stranger") =>
  parse(await execAs(pod, command(targets)));
const each = (targets: string[], result: string) =>
  Object.fromEntries(targets.map((target) => [target, result]));

const podIp = (sessionId: string) =>
  kubectl(["get", "pod", `sandbox-${sessionId}`, "-n", sandboxNamespace, "-o", "jsonpath={.status.podIP}"]);

beforeAll(async () => {
  await Promise.all([provider.create(spec), provider.create(neighbour)]);
  await provider.sync(neighbour.sessionId, { files: APP, deleted: [] });
  await provider.start(neighbour.sessionId);
  await provider.waitUntilReady(neighbour.sessionId);
});
afterAll(() => Promise.all([provider.destroy(spec.sessionId), provider.destroy(neighbour.sessionId)]));

/** On port 443, because every other port is closed anyway. */
const RANGES: [string, string[]][] = [
  ["cloud metadata", ["169.254.169.254:443", "169.254.170.2:443"]],
  ["10.0.0.0/8", ["10.0.0.1:443", "10.254.0.1:443"]],
  ["172.16.0.0/12", ["172.16.0.1:443", "172.31.255.254:443"]],
  ["192.168.0.0/16", ["192.168.0.1:443", "192.168.255.254:443"]],
  ["100.64.0.0/10", ["100.64.0.1:443", "100.127.255.254:443"]],
];

describe("a sandbox cannot connect to", () => {
  it.each(RANGES)("%s", async (_name, targets) => {
    expect(await fromSandbox(targets)).toEqual(each(targets, "ECONNREFUSED"));
  });

  it("those ranges because of the policy, and not because somebody there refuses", async () => {
    const targets = RANGES.flatMap(([, addresses]) => addresses);
    expect(Object.values(await fromOutside(targets))).not.toContain("ECONNREFUSED");
  });

  it("cloud metadata over plain HTTP", async () => {
    const targets = ["169.254.169.254:80"];
    expect(await fromSandbox(targets)).toEqual(each(targets, "ECONNREFUSED"));
  });

  it("the Kubernetes API and the node, although other pods can", async () => {
    const service = kubectl(["get", "service", "kubernetes", "-n", "default", "-o", "jsonpath={.spec.clusterIP}"]);
    const node = kubectl(["get", "endpointslices", "-n", "default", "-l", "kubernetes.io/service-name=kubernetes",
      "-o", "jsonpath={.items[0].endpoints[0].addresses[0]}:{.items[0].ports[0].port}"]);
    const kubelet = `${node.replace(/:\d+$/, "")}:10250`;
    const targets = [`${service}:443`, node, kubelet];
    expect(await fromOutside(targets)).toEqual(each(targets, "open"));
    expect(await fromSandbox(targets)).toEqual(each(targets, "ECONNREFUSED"));
  });

  it("another sandbox, although the preview proxy can", async () => {
    const targets = [`${podIp(neighbour.sessionId)}:5173`];
    expect(await fromOutside(targets, "preview-proxy")).toEqual(each(targets, "open"));
    expect(await fromSandbox(targets)).toEqual(each(targets, "ECONNREFUSED"));
  });

  it("public addresses on other ports than 443", async () => {
    const targets = ["1.1.1.1:80", "8.8.8.8:53"];
    expect(await fromOutside(targets)).toEqual(each(targets, "open"));
    expect(await fromSandbox(targets)).toEqual(each(targets, "ECONNREFUSED"));
  });

  it("anything by IPv6", async () => {
    const targets = ["2606:4700:4700::1111:443", "fd00:ec2::254:80", "fe80::1:80"];
    expect(Object.values(await fromSandbox(targets))).not.toContain("open");
  });
});

it("a sandbox can reach the npm registry", async () => {
  const targets = ["registry.npmjs.org:443"];
  expect(await fromSandbox(targets)).toEqual(each(targets, "open"));
});

it("a sandbox takes connections from the preview proxy only", async () => {
  const targets = [`${podIp(neighbour.sessionId)}:5173`];
  expect(await fromOutside(targets)).toEqual(each(targets, "ECONNREFUSED"));
});
