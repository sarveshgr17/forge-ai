import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { KubeConfig } from "@kubernetes/client-node";
import Docker from "dockerode";
import type { TestProject } from "vitest/node";
import { SANDBOX_IMAGE } from "../src/providers/docker.ts";
import { deleteTestNamespaces } from "./k8s.ts";

declare module "vitest" {
  interface ProvidedContext {
    sandboxImage: string;
  }
}

/** The tests create and delete namespaces, which must not happen in a cluster that matters. */
function requireTestCluster(): void {
  const config = new KubeConfig();
  config.loadFromDefault();
  const context = config.getCurrentContext();
  const { hostname } = new URL(config.getCurrentCluster()?.server ?? "http://none");
  if (["127.0.0.1", "localhost", "[::1]"].includes(hostname)) return;
  if (process.env.K8S_TEST_CONTEXT === context) return;
  throw new Error(`"${context}" is not a local cluster. To use it, set K8S_TEST_CONTEXT=${context}`);
}

/** The cluster cannot see Docker's images, so this puts the sandbox's into a registry. */
async function pushImage(): Promise<string> {
  const root = join(import.meta.dirname, "../../..");
  execFileSync("docker", ["compose", "up", "-d", "--wait", "registry"], { cwd: root, stdio: "pipe" });
  const docker = new Docker();
  const image = docker.getImage(SANDBOX_IMAGE);
  const { Id } = await image.inspect().catch((cause: unknown) => {
    throw new Error(`The image ${SANDBOX_IMAGE} is missing. Run: docker compose build sandbox-image`, { cause });
  });
  const repo = `localhost:${process.env.REGISTRY_PORT ?? "5001"}/forge-sandbox`;
  const tag = Id.replace("sha256:", "").slice(0, 12); // so that the cluster never uses an old one
  await image.tag({ repo, tag });
  const pushed = docker.getImage(`${repo}:${tag}`);
  try {
    // Without the docker command, whose credential helper may not work in WSL.
    const progress = await pushed.push({ authconfig: { username: "", password: "", serveraddress: "" } });
    await new Promise<void>((resolve, reject) => {
      docker.modem.followProgress(progress, (error) => { if (error) reject(error); else resolve(); });
    });
  } finally {
    await pushed.remove(); // only the extra name
  }
  return `${repo}:${tag}`;
}

export async function setup(project: TestProject): Promise<void> {
  requireTestCluster();
  deleteTestNamespaces(); // from a run that was killed
  project.provide("sandboxImage", await pushImage());
}

export function teardown(): void {
  deleteTestNamespaces();
}
