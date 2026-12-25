import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createK8sHarness, kubectl } from "./k8s.ts";
import { newSpec, text } from "./provider-contract.ts";

const { provider, exec, get, sandboxNamespace } = createK8sHarness();
const spec = newSpec();
const { sessionId } = spec;
const sh = (script: string) => exec(sessionId, ["sh", "-c", script]);
let target: string;

beforeAll(async () => { ({ target } = await provider.create(spec)); });
afterAll(() => provider.destroy(sessionId));

it("runs on gVisor's kernel, not the node's", async () => {
  const node = kubectl(["get", "nodes", "-o", "jsonpath={.items[0].status.nodeInfo.kernelVersion}"]);
  const { output } = await sh("uname -r");
  expect(output).toContain("gvisor");
  expect(output.trim()).not.toBe(node);
});

it("runs as an ordinary user", async () => {
  expect((await sh("id -u; id -g; id -G")).output.trim().split("\n")).toEqual(["1000", "1000", "1000"]);
});

it("has no capabilities and cannot gain any", async () => {
  for (const process of ["1", "self"]) {
    const { output } = await sh(`cat /proc/${process}/status`);
    for (const set of ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"]) {
      expect(output).toMatch(new RegExp(`^${set}:\\s+0+$`, "m"));
    }
    expect(output).toMatch(/^NoNewPrivs:\s+1$/m);
    expect(output).toMatch(/^Seccomp:\s+2$/m);
  }
});

it("can write to its workspace and /tmp only", async () => {
  expect((await sh("touch /workspace/a /tmp/a")).exitCode).toBe(0);
  const { output } = await sh("for d in / /etc /usr /home/node /var /run; do touch $d/a && echo WROTE $d; done");
  expect(output).not.toContain("WROTE");
  expect((await sh("grep ' / ' /proc/mounts")).output).toMatch(/[ ,]ro[ ,]/);
});

it("cannot fill the node's disk or memory", async () => {
  for (const [folder, size] of [["/workspace", 640], ["/tmp", 256]] as const) {
    const { output } = await sh(`head -c 1G /dev/zero > ${folder}/big; stat -c %s ${folder}/big; rm ${folder}/big`);
    expect(output).toMatch(/No space left/);
    expect(output).toContain(String(size * 1024 * 1024));
  }
});

it("has no service account token", async () => {
  expect((await sh("ls /var/run/secrets /run/secrets")).exitCode).not.toBe(0);
  expect((await sh("grep -c secrets /proc/mounts; true")).output.trim()).toBe("0");
});

it("holds no credentials, in the environment or as URLs in its files", async () => {
  await provider.sync(sessionId, { files: [text("package.json", "{}")], deleted: [] });
  const { output } = await sh("env; cat /proc/1/environ | tr '\\0' '\\n'; grep -rlE 'X-Amz-|S3_|DATABASE_URL' /workspace /tmp");
  expect(output).toContain("NODE_ENV=");
  expect(output).not.toMatch(/S3_|AWS|X-Amz|DATABASE|REDIS|TOKEN|SECRET|PASSWORD|JWT|KEY=/i);
});

it("collects processes that lost their parent", async () => {
  await sh("for i in 1 2 3; do sh -c 'sleep 0.2 &'; done; sleep 1");
  expect((await sh("cat /proc/[0-9]*/status | grep -c '^State:.*Z'; true")).output.trim()).toBe("0");
});

it("takes files of 60 MB in one go", async () => {
  const content = Buffer.alloc(60 * 1024 * 1024, "x");
  await provider.sync(sessionId, { files: [{ path: "large", content }], deleted: [] });
  expect((await sh("stat -c %s large; rm large")).output.trim()).toBe(String(content.length));
});

it("has the limits, the deadline and the runtime that the node enforces", () => {
  const pod = kubectl(["get", "pod", `sandbox-${sessionId}`, "-n", sandboxNamespace, "-o",
    "jsonpath={.spec.runtimeClassName} {.spec.activeDeadlineSeconds} {.spec.containers[0].resources.limits}"]);
  expect(pod).toMatch(/^gvisor \d+ \{"cpu":"1","ephemeral-storage":"\d+Mi","memory":"1536Mi"\}$/);
});

it("builds and serves the starter template", { timeout: 300_000 }, async () => {
  const root = join(import.meta.dirname, "../../api/templates/starter");
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((path) => ({ path: relative(root, path), content: readFileSync(path) }));
  await provider.sync(sessionId, { files, deleted: [] });
  await provider.install(sessionId);
  await provider.start(sessionId);
  await provider.waitUntilReady(sessionId);
  const page = await get(sessionId, target);
  expect(page).toMatchObject({ status: 200, body: expect.stringContaining('<div id="root">') as string });
  // Vite accepts the host name, and has compiled the app.
  const module = await get(sessionId, `${target}/src/App.tsx`);
  expect(module).toMatchObject({ status: 200, body: expect.stringContaining("jsx") as string });
});
