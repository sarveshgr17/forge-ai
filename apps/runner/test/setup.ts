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
  for (const label of ["forge.egress-proxy=true", "forge.preview-proxy=true"]) {
    const proxies = await docker.listContainers({ filters: { label: [label] } });
    if (proxies.length === 0) throw new Error(`No container is running with ${label}. ${HINT}`);
  }
}
