import { generateKeyPairSync, type KeyObject, randomUUID } from "node:crypto";
import { join } from "node:path";
import type Docker from "dockerode";
import { vi } from "vitest";
import { docker, envOf, serviceContainer } from "./stack.ts";

const DEFAULT = "forge-ai_default";
const DATABASE = "forge-ai_database";
/** As in docker-compose.yml. */
const HARDENED: Docker.HostConfig = {
  Init: true, ReadonlyRootfs: true, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges:true"], Tmpfs: { "/tmp": "" },
};

export interface Instance {
  /** Its own Nginx, from this machine. */
  url: string;
  /** The same, for a browser on the Compose network. */
  webHost: string;
  /** Where the internal port is too, for others on the network. */
  apiHost: string;
  /** What signs its access tokens. */
  jwt: { privateKey: KeyObject; publicKey: KeyObject };
  api: Docker.Container;
  close: () => Promise<void>;
}

interface Started { name: string; container: Docker.Container }

/**
 * Starts an Nginx that this machine can reach. Now and then Docker Desktop starts a container
 * whose host port stays closed, and waiting does not open it, but another container gets another
 * port. Only that is tried again: an Nginx that does not work is an error at once.
 */
async function startWeb(start: (attempt: number) => Promise<Started>): Promise<{ name: string; url: string }> {
  for (let attempt = 1; ; attempt++) {
    const { name, container } = await start(attempt);
    const { NetworkSettings } = await container.inspect();
    const url = `http://127.0.0.1:${NetworkSettings.Ports["8080/tcp"]?.[0]?.HostPort ?? ""}`;
    try {
      // Any answer will do. It usually takes less than 100 ms.
      await vi.waitFor(() => fetch(url, { signal: AbortSignal.timeout(2000) }), { timeout: 10_000, interval: 100 });
      return { name, url };
    } catch (cause) {
      if (!(await servesInside(container))) {
        const logs = await container.logs({ stdout: true, stderr: true, tail: 20 });
        throw new Error(`Nginx does not work in ${name}: ${logs.toString()}`, { cause });
      }
      if (attempt === 3) throw new Error(`Docker did not open a host port for ${name}: ${url}`, { cause });
      console.warn(`Docker did not open ${url} for ${name}. Trying another port.`);
    }
  }
}

async function servesInside(container: Docker.Container): Promise<boolean> {
  if (!(await container.inspect()).State.Running) return false;
  const exec = await container.exec({
    Cmd: ["wget", "-q", "--spider", "-T", "5", "http://127.0.0.1:8080/"], AttachStdout: true, AttachStderr: true,
  });
  const output = await exec.start({});
  await new Promise((resolve, reject) => { output.on("end", resolve).on("error", reject).resume(); });
  return (await exec.inspect()).ExitCode === 0;
}

/**
 * A second API with an Nginx in front, next to those of Compose: the same images, database,
 * queues and runner. It differs in three ways. Its model is scripts/fake-gemini.ts, so that tests
 * never call Google, whatever key is in .env. We know its signing key, and may kill it. And
 * it sends no email, so that its users need not confirm their address (accounts.e2e.ts does).
 */
export async function startInstance(): Promise<Instance> {
  const id = randomUUID().slice(0, 8);
  const started: Docker.Container[] = [];
  const close = async () => {
    await Promise.all(started.map((container) => container.remove({ force: true })));
  };
  const start = async (role: string, options: Docker.ContainerCreateOptions, networks = [DEFAULT]) => {
    const name = `forge-e2e-${role}-${id}`;
    const container = await docker.createContainer({
      name,
      ...options,
      HostConfig: { ...HARDENED, NetworkMode: DEFAULT, ...options.HostConfig },
      NetworkingConfig: { EndpointsConfig: Object.fromEntries(networks.map((network) => [network, {}])) },
    });
    started.push(container);
    await container.start();
    return { name, container };
  };

  try {
    const { info } = await serviceContainer("api");
    const jwt = generateKeyPairSync("ed25519");
    const gemini = await start("gemini", {
      Image: "forge-api",
      Cmd: ["node", "/scripts/fake-gemini.ts"],
      Env: ["PORT=8080", "FIRST_TOKEN_MS=150"],
      HostConfig: { Binds: [`${join(import.meta.dirname, "../scripts")}:/scripts:ro`] },
    });
    const env = {
      ...envOf(info),
      DATABASE_POOL_SIZE: "10", // Postgres allows 100 in all
      EMAIL_DISABLED: "true",
      GOOGLE_GENERATIVE_AI_API_KEY: "fake",
      GOOGLE_GENERATIVE_AI_BASE_URL: `http://${gemini.name}:8080`,
      JWT_PRIVATE_KEY: jwt.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    };
    const api = await start("api", {
      Image: "forge-api",
      Cmd: ["node", "src/server.ts"],
      Env: Object.entries(env).map(([name, value]) => `${name}=${value}`),
    }, [DEFAULT, DATABASE]);
    const web = await startWeb((attempt) => start(`web${String(attempt)}`, {
      Image: "forge-web",
      Env: [`API_UPSTREAM=${api.name}:3000`],
      ExposedPorts: { "8080/tcp": {} },
      HostConfig: { PortBindings: { "8080/tcp": [{ HostIp: "127.0.0.1", HostPort: "" }] } },
    }));
    const { url } = web;
    await vi.waitFor(async () => {
      const { status } = await fetch(`${url}/api/projects`);
      if (status !== 401) throw new Error(`Not ready: ${String(status)}`);
    }, { timeout: 60_000, interval: 250 });
    return { url, webHost: `${web.name}:8080`, apiHost: api.name, jwt, api: api.container, close };
  } catch (error) {
    await close();
    throw error;
  }
}
