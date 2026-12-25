import Docker from "dockerode";
import { SANDBOX_IMAGE } from "../src/providers/docker.ts";

const HINT = "Run: docker compose up -d --build --wait";

export async function setup(): Promise<void> {
  const docker = new Docker();
  try {
    await docker.ping();
  } catch (cause) {
    throw new Error("Docker is not reachable", { cause });
  }
  await docker.getImage(SANDBOX_IMAGE).inspect().catch((cause: unknown) => {
    throw new Error(`The image ${SANDBOX_IMAGE} is missing. ${HINT}`, { cause });
  });
  const proxies = await docker.listContainers({ filters: { label: ["forge.egress-proxy=true"] } });
  if (proxies.length === 0) throw new Error(`The egress proxy is not running. ${HINT}`);
}
