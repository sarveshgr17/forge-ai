import { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import type Docker from "dockerode";
import { pack } from "tar-stream";
import { type FileChanges, SandboxError, type SandboxProvider, type SandboxSpec } from "./types.ts";

/** Built from infra/sandbox. */
export const SANDBOX_IMAGE = "forge-sandbox:local";

const PORT = "5173";
const MIB = 1024 * 1024;

const EGRESS_PROXY_LABEL = "forge.egress-proxy=true";
const EGRESS_PROXY = "http://egress-proxy:3128";
const PREVIEW_PROXY_LABEL = "forge.preview-proxy=true";

const NAMESPACE_LABEL = "forge.namespace";
const SESSION_LABEL = "forge.session";
const SLUG_LABEL = "forge.slug";

const SYNC_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 4 * 60_000;
const READY_TIMEOUT_MS = 60_000;

/** How much of a command's output is kept for the logs. */
const OUTPUT_LIMIT = 4000;

const START = `rm -f /tmp/dev.exited
npm run dev -- --host 0.0.0.0 --port ${PORT} --strictPort > /tmp/dev.log 2>&1
touch /tmp/dev.exited`;

/** Runs inside the sandbox, because the runner is not on its network. */
const WAIT_UNTIL_READY = `
const { existsSync } = require("node:fs");
const check = () => fetch("http://127.0.0.1:${PORT}/", { signal: AbortSignal.timeout(10_000) })
  .then((response) => response.status < 500, () => false);
(async () => {
  while (!(await check())) {
    if (existsSync("/tmp/dev.exited")) process.exit(1);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  process.exit(0);
})();`;

const isNotFound = (error: unknown) =>
  error instanceof Error && "statusCode" in error && error.statusCode === 404;

/** Paths are data here: tar and `rm --` take any name that a project may have. */
async function createArchive({ files }: FileChanges): Promise<Buffer> {
  const archive = pack();
  for (const { path, content } of files) archive.entry({ name: path, mode: 0o644 }, content);
  archive.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of archive) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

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

  /** Runs a command and returns the end of its output. */
  async function run(
    sessionId: string,
    command: string[],
    { timeoutMs, stdin, env = [] }: { timeoutMs: number; stdin?: Buffer; env?: string[] },
  ): Promise<{ exitCode: number | null; output: string }> {
    const exec = await containerOf(sessionId).exec({
      Cmd: command,
      Env: env,
      AttachStdin: stdin !== undefined,
      AttachStdout: true,
      AttachStderr: true,
    });
    const stream = await exec.start(stdin ? { hijack: true, stdin: true } : {});
    let output = "";
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        output = (output + chunk.toString()).slice(-OUTPUT_LIMIT);
        done();
      },
    });
    try {
      docker.modem.demuxStream(stream, sink, sink);
      if (stdin) stream.write(stdin);
      await finished(stream, { writable: false, signal: AbortSignal.timeout(timeoutMs) });
    } catch (cause) {
      // The command may still run. The caller gives up on the whole sandbox.
      throw new Error(`Command did not finish: ${output}`, { cause });
    } finally {
      stream.destroy();
    }
    const { ExitCode: exitCode } = await exec.inspect();
    return { exitCode, output };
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

  return {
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
      return { ref, target: `http://${name}:${PORT}` };
    },

    async sync(sessionId, changes) {
      const step = async (command: string[], stdin?: Buffer) => {
        const options = { timeoutMs: SYNC_TIMEOUT_MS, ...(stdin && { stdin }) };
        const { exitCode, output } = await run(sessionId, command, options);
        if (exitCode !== 0) throw new Error(`Could not write files: ${output}`);
      };
      if (changes.deleted.length > 0) {
        await step(["rm", "-rf", "--", ...changes.deleted]);
      }
      if (changes.files.length > 0) {
        const archive = await createArchive(changes);
        // `head` ends the input after the archive. Closing it would depend on every proxy on
        // the way passing on a half-closed connection.
        // --recursive-unlink lets a file replace what is left of a folder with its name.
        const unpack = 'head -c "$1" | tar -x --no-same-owner --recursive-unlink';
        await step(["sh", "-c", unpack, "sh", String(archive.length)], archive);
      }
    },

    async install(sessionId) {
      const env = [
        `npm_config_https_proxy=${EGRESS_PROXY}`,
        `npm_config_proxy=${EGRESS_PROXY}`,
        "npm_config_cache=/tmp/npm-cache",
      ];
      // `install` rather than `ci`: an edited package.json need not match the lockfile.
      const script = "npm install --no-audit --no-fund --loglevel=error; s=$?; rm -rf /tmp/npm-cache; exit $s";
      const options = { timeoutMs: INSTALL_TIMEOUT_MS, env };
      const { exitCode, output } = await run(sessionId, ["sh", "-c", script], options).catch(
        (cause: unknown) => {
          throw new SandboxError("INSTALL_FAILED", "npm install did not finish", { cause });
        },
      );
      if (exitCode !== 0) throw new SandboxError("INSTALL_FAILED", `npm install failed: ${output}`);
    },

    async start(sessionId) {
      // Vite refuses host names that it does not know. The preview proxy uses this one.
      const Env = [`__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=${nameOf(sessionId)}`];
      const exec = await containerOf(sessionId).exec({ Cmd: ["sh", "-c", START], Env });
      await exec.start({ Detach: true });
    },

    async waitUntilReady(sessionId) {
      const options = { timeoutMs: READY_TIMEOUT_MS };
      const failure = await run(sessionId, ["node", "-e", WAIT_UNTIL_READY], options).then(
        ({ exitCode }) => (exitCode === 0 ? undefined : { cause: "The dev server exited" }),
        (cause: unknown) => ({ cause }),
      );
      if (!failure) return;
      const tail = ["tail", "-c", "2000", "/tmp/dev.log"];
      const { output } = await run(sessionId, tail, { timeoutMs: 5000 }).catch(() => ({ output: "" }));
      throw new SandboxError("START_FAILED", `The app did not start: ${output}`, failure);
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
