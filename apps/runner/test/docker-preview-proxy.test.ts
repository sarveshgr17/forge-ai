import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createDockerHarness, docker } from "./docker.ts";

const { provider, containerOf } = createDockerHarness();

async function networksOfProxy(): Promise<string[]> {
  const [proxy] = await docker.listContainers({ filters: { label: ["forge.preview-proxy=true"] } });
  if (!proxy) throw new Error("The preview proxy is not running");
  const { NetworkSettings } = await docker.getContainer(proxy.Id).inspect();
  return Object.keys(NetworkSettings.Networks);
}

it("the preview proxy is on a sandbox's network for as long as the sandbox exists", async () => {
  const sessionId = randomUUID();
  await provider.create({ sessionId, slug: "a".repeat(24) });
  const { NetworkSettings } = await containerOf(sessionId).inspect();
  const [network = ""] = Object.keys(NetworkSettings.Networks);
  expect(await networksOfProxy()).toContain(network);
  await provider.destroy(sessionId);
  expect(await networksOfProxy()).not.toContain(network);
});
