import { finished } from "node:stream/promises";
import type Docker from "dockerode";
import { createCommands, createTail, PORT, type RunOptions } from "./commands.ts";
import type { SandboxProvider, SandboxSpec } from "./types.ts";

/** Built from infra/sandbox. */
export const SANDBOX_IMAGE = "forge-sandbox:local";

const MIB = 1024 * 1024;

const EGRESS_PROXY_LABEL = "forge.egress-proxy=true";
const EGRESS_PROXY = "http://egress-proxy:3128";
const PREVIEW_PROXY_LABEL = "forge.preview-proxy=true";

const NAMESPACE_LABEL = "forge.namespace";
const SESSION_LABEL = "forge.session";
const SLUG_LABEL = "forge.slug";

const toList = (env: Record<string, string>) =>
  Object.entries(env).map(([name, value]) => `${name}=${value}`);

const isNotFound = (error: unknown) =>
  error instanceof Error && "statusCode" in error && error.statusCode === 404;

/**
 * Sandboxes as hardened containers, for local use and CI. They share the host's kernel.
 *
 * Each has a network of its own, on which there are only the egress proxy and the preview proxy.
 * Neither passes traffic from one of its networks to another by itself. The network is
 * internal and its bridge has no address (this needs Docker 28), so nothing is routed out of
 * it, not even to the host.
 */
export function createDockerProvider({
  docker,
  namespace,
}: {
  docker: Docker;
  /** Sandboxes of other namespaces are left alone. Also the start of every name. */
  namespace: string;
}): SandboxProvider {
  // Everything is found by its name. The socket proxy allows only names like these.
  const nameOf = (sessionId: string) => `${namespace}-${sessionId}`;
  const containerOf = (sessionId: string) => docker.getContainer(nameOf(sessionId));
  const filters = { label: [`${NAMESPACE_LABEL}=${namespace}`] };

  async function run(
    sessionId: string,
    command: string[],
    { timeoutMs, stdin, env = {}, stdout }: RunOptions,
  ): Promise<{ exitCode: number | null; output: string }> {
    const exec = await containerOf(sessionId).exec({
      Cmd: command,
      Env: toList(env),
      AttachStdin: stdin !== undefined,
      AttachStdout: true,
      AttachStderr: true,
    });
    const stream = await exec.start(stdin ? { hijack: true, stdin: true } : {});
    const output = createTail();
    const sink = output.open();
    try {
      docker.modem.demuxStream(stream, stdout ?? sink, sink);
      if (stdin) stream.write(stdin);
      await finished(stream, { writable: false, signal: AbortSignal.timeout(timeoutMs) });
    } catch (cause) {
      // The command may still run. The caller gives up on the whole sandbox.
      throw new Error(`Command did not finish: ${output.read()}`, { cause });
    } finally {
      stream.destroy();
    }
    const { ExitCode: exitCode } = await exec.inspect();
    return { exitCode, output: output.read() };
  }

  async function runDetached(sessionId: string, command: string[], env: Record<string, string>): Promise<void> {
    const exec = await containerOf(sessionId).exec({ Cmd: command, Env: toList(env) });
    await exec.start({ Detach: true });
  }

  async function connectProxy(network: Docker.Network, label: string, aliases: string[]): Promise<void> {
    const [proxy] = await docker.listContainers({ filters: { label: [label] } });
    if (!proxy) throw new Error(`No container is running with the label ${label}`);
    await network.connect({ Container: proxy.Id, EndpointConfig: { Aliases: aliases } });
  }

  async function destroyContainer(sessionId: string): Promise<void> {
    const container = containerOf(sessionId);
    try {
      await container.remove({ force: true, v: true });
    } catch (error) {
      if (isNotFound(error)) return;
      // 409: someone else is removing it already.
      if (!(error instanceof Error && "statusCode" in error && error.statusCode === 409)) throw error;
      await container.wait({ condition: "removed" }).catch((cause: unknown) => {
        if (!isNotFound(cause)) throw cause;
      });
    }
  }

  async function destroyNetwork(sessionId: string): Promise<void> {
    const network = docker.getNetwork(nameOf(sessionId));
    try {
      const { Containers } = await network.inspect();
      for (const id of Object.keys(Containers ?? {})) {
        // If this fails, then so does the removal, unless somebody else was faster.
        await network.disconnect({ Container: id, Force: true }).catch(() => undefined);
      }
      await network.remove();
    } catch (error) {
      const isGone = await network.inspect().then(() => false, isNotFound);
      if (!isGone) throw error;
    }
  }

  const installEnv = { npm_config_https_proxy: EGRESS_PROXY, npm_config_proxy: EGRESS_PROXY };

  return {
    ...createCommands({ run, runDetached }, { hostOf: nameOf, installEnv }),

    async create({ sessionId, slug }: SandboxSpec) {
      const name = nameOf(sessionId);
      const Labels = {
        [NAMESPACE_LABEL]: namespace,
        [SESSION_LABEL]: sessionId,
        [SLUG_LABEL]: slug,
      };
      const network = await docker.createNetwork({
        Name: name,
        Driver: "bridge",
        Internal: true,
        EnableIPv6: false,
        Options: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" },
        Labels,
      });
      // By name from here on, because the socket proxy does not know IDs.
      await connectProxy(docker.getNetwork(name), EGRESS_PROXY_LABEL, [new URL(EGRESS_PROXY).hostname]);
      await connectProxy(docker.getNetwork(name), PREVIEW_PROXY_LABEL, []);
      const { id: ref } = await docker.createContainer({
        name,
        Image: SANDBOX_IMAGE,
        User: "node",
        Labels,
        HostConfig: {
          NetworkMode: network.id,
          Init: true,
          ReadonlyRootfs: true,
          CapDrop: ["ALL"],
          SecurityOpt: ["no-new-privileges:true"],
          Memory: 1536 * MIB,
          MemorySwap: 1536 * MIB, // the same number means no swap
          NanoCpus: 1e9,
          PidsLimit: 256,
          Ulimits: [{ Name: "nofile", Soft: 16_384, Hard: 16_384 }],
          // In memory, so that they have a size limit and vanish with the container. They
          // count towards its memory.
          Tmpfs: {
            "/workspace": "rw,exec,nosuid,nodev,size=640m,mode=0700,uid=1000,gid=1000",
            "/tmp": "rw,noexec,nosuid,nodev,size=256m,mode=0700,uid=1000,gid=1000",
          },
          LogConfig: { Type: "none", Config: {} }, // otherwise output could fill the host's disk
        },
      });
      await containerOf(sessionId).start();
      // The name, not the address: Docker gives addresses to the next sandbox.
      return { ref, target: `http://${name}:${String(PORT)}` };
    },

    async destroy(sessionId) {
      await destroyContainer(sessionId);
      await destroyNetwork(sessionId);
    },

    async list() {
      const [containers, networks] = await Promise.all([
        docker.listContainers({ all: true, filters }),
        docker.listNetworks({ filters }),
      ]);
      const specs = new Map<string, SandboxSpec>();
      for (const { Labels = {} } of [...containers, ...networks]) {
        const { [SESSION_LABEL]: sessionId, [SLUG_LABEL]: slug } = Labels;
        if (sessionId !== undefined && slug !== undefined) specs.set(sessionId, { sessionId, slug });
      }
      return [...specs.values()];
    },
  };
}
