import { randomUUID } from "node:crypto";
import Docker from "dockerode";
import { afterAll } from "vitest";
import { createDockerProvider, SANDBOX_IMAGE } from "../src/providers/docker.ts";
import type { Harness } from "./provider-contract.ts";

export const docker = new Docker();

async function runIn(container: Docker.Container, command: string[]) {
  const exec = await container.exec({ Cmd: command, AttachStdout: true, AttachStderr: true });
  const output = await collect(await exec.start({}));
  return { exitCode: (await exec.inspect()).ExitCode ?? -1, output };
}

/** Removes the frame headers that Docker puts in front of each piece of output. */
async function collect(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks);
  const parts: Buffer[] = [];
  for (let at = 0; at + 8 <= raw.length; ) {
    const end = at + 8 + raw.readUInt32BE(at + 4);
    parts.push(raw.subarray(at + 8, end));
    at = end;
  }
  return Buffer.concat(parts).toString();
}

/** Runs a script in a container of its own, like the preview proxy will be. */
export async function runOn(network: string, script: string, args: string[] = []) {
  const container = await docker.createContainer({
    Image: SANDBOX_IMAGE,
    HostConfig: { NetworkMode: network },
  });
  try {
    await container.start();
    return await runIn(container, ["node", "-e", script, "--", ...args]);
  } finally {
    await container.remove({ force: true });
  }
}

const GET = `fetch(process.argv[1]).then(async (r) =>
  console.log(JSON.stringify({ status: r.status, body: await r.text() })))`;

/** Uses names of its own, so that neither a running runner nor another test interferes. */
export function createDockerHarness(): Harness & { containerOf: (id: string) => Docker.Container } {
  const namespace = `forge-test-${randomUUID().slice(0, 8)}`;
  const provider = createDockerProvider({ docker, namespace });
  const containerOf = (sessionId: string) => docker.getContainer(`${namespace}-${sessionId}`);

  afterAll(async () => {
    for (const { sessionId } of await provider.list()) await provider.destroy(sessionId);
  });

  return {
    provider,
    containerOf,
    exec: (sessionId, command) => runIn(containerOf(sessionId), command),
    async get(sessionId, url) {
      const { output } = await runOn(`${namespace}-${sessionId}`, GET, [url]);
      return JSON.parse(output) as { status: number; body: string };
    },
    async leftovers(sessionId) {
      const filters = { name: [sessionId] };
      const [containers, networks, volumes] = await Promise.all([
        docker.listContainers({ all: true, filters }),
        docker.listNetworks({ filters }),
        docker.listVolumes({ filters }),
      ]);
      return [
        ...containers.flatMap((container) => container.Names),
        ...networks.map((network) => network.Name),
        ...volumes.Volumes.map((volume) => volume.Name),
      ];
    },
  };
}
