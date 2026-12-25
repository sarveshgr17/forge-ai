import { beforeAll, expect, it } from "vitest";
import { createDockerHarness } from "./docker.ts";
import { newSpec, text } from "./provider-contract.ts";

const { provider, containerOf, exec } = createDockerHarness();
const spec = newSpec();
const { sessionId } = spec;
const sh = (script: string) => exec(sessionId, ["sh", "-c", script]);

beforeAll(() => provider.create(spec));

it("runs as an ordinary user", async () => {
  expect((await sh("id -u; id -g; id -G")).output.trim().split("\n")).toEqual(["1000", "1000", "1000"]);
});

it("has no capabilities, cannot gain any, and has a system call filter", async () => {
  // PID 1 as well as a new process, because `exec` could differ from the container.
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
});

it("has limits on memory, swap, CPU, processes and disk", async () => {
  const { HostConfig } = await containerOf(sessionId).inspect();
  expect(HostConfig.Memory).toBeGreaterThan(0);
  expect(HostConfig.MemorySwap).toBe(HostConfig.Memory);
  expect(HostConfig.NanoCpus).toBeGreaterThan(0);
  // And as the kernel sees them:
  const { output } = await sh("cd /sys/fs/cgroup; cat memory.max pids.max cpu.max");
  expect(output).not.toMatch(/max/);

  const filled = await sh("head -c 2G /dev/zero > /workspace/big; stat -c %s /workspace/big; rm /workspace/big");
  expect(filled.output).toMatch(/No space left/);
});

it("stops a fork bomb at the process limit, and survives it", async () => {
  const { output } = await sh("for i in $(seq 1000); do sleep 5 & done 2>&1 | tail -1; true");
  expect(output).toMatch(/fork|Resource temporarily unavailable/i);
  await sh("pkill sleep -P $$; true");
});

it("sees nothing of the host: no mounts, no Docker socket, no shared namespaces", async () => {
  const { HostConfig, Mounts, Config } = await containerOf(sessionId).inspect();
  expect(HostConfig.Privileged).toBe(false);
  expect(HostConfig.Binds ?? []).toEqual([]);
  expect(HostConfig.Devices ?? []).toEqual([]);
  expect(Mounts.filter((mount) => (mount as { Type?: string }).Type !== "tmpfs")).toEqual([]);
  for (const mode of [HostConfig.PidMode, HostConfig.IpcMode, HostConfig.UTSMode, HostConfig.UsernsMode]) {
    expect(mode ?? "").not.toMatch(/host|container/);
  }
  expect(HostConfig.PortBindings ?? {}).toEqual({});
  expect(HostConfig.RestartPolicy?.Name || "no").toBe("no");
  expect(Config.User).toBe("node");
  expect((await sh("ls /var/run/docker.sock")).exitCode).not.toBe(0);
});

it("holds no credentials, in the environment or as URLs in its files", async () => {
  await provider.sync(sessionId, { files: [text("package.json", "{}")], deleted: [] });
  const { output } = await sh("env; cat /proc/1/environ; grep -rlE 'X-Amz-|S3_|DATABASE_URL' /workspace /tmp");
  expect(output).not.toMatch(/S3_|AWS|X-Amz|DATABASE|REDIS|TOKEN|SECRET|PASSWORD|JWT|KEY=/i);
});
