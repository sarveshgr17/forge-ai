import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { type Browser, chromium } from "playwright";
import { vi } from "vitest";
import { docker } from "./stack.ts";

// Through `playwright`, because pnpm does not let us see its own dependency.
const require = createRequire(createRequire(import.meta.url).resolve("playwright"));
const core = dirname(require.resolve("playwright-core/package.json"));
const { version } = require(join(core, "package.json")) as { version: string };
const IMAGE = `mcr.microsoft.com/playwright:v${version}-noble`;

/** The names that a user's browser finds on this machine, by the containers that serve them. */
const HOSTS = "MAP *.preview.localhost preview-proxy:3002, MAP localhost web:8080";

/** Runs in the container. The host's Playwright then drives the browser over a WebSocket. */
const serve = (wsPath: string) => `
  require("/playwright").chromium.launchServer({
    host: "0.0.0.0", port: 3000, wsPath: ${JSON.stringify(wsPath)},
    args: [${JSON.stringify(`--host-resolver-rules=${HOSTS}`)}],
  }).then(() => console.log("ready"));`;

async function pullImage(): Promise<void> {
  if (await docker.getImage(IMAGE).inspect().then(() => true, () => false)) return;
  const progress = (await docker.pull(IMAGE));
  await new Promise<void>((resolve, reject) => {
    docker.modem.followProgress(progress, (error) => { if (error) reject(error); else resolve(); });
  });
}

/**
 * Chromium in Playwright's own image, because it needs system libraries that not every machine
 * has. It is on the network of the Compose services, which it sees under their public names.
 */
export async function openBrowser(): Promise<{ browser: Browser; close: () => Promise<void> }> {
  await pullImage();
  const wsPath = `/${randomUUID()}`;
  const container = await docker.createContainer({
    Image: IMAGE,
    Cmd: ["node", "-e", serve(wsPath)],
    User: "pwuser",
    ExposedPorts: { "3000/tcp": {} },
    HostConfig: {
      AutoRemove: true,
      Init: true,
      Binds: [`${core}:/playwright:ro`],
      NetworkMode: "forge-ai_default",
      PortBindings: { "3000/tcp": [{ HostIp: "127.0.0.1", HostPort: "" }] },
      ShmSize: 512 * 1024 * 1024,
    },
  });
  const remove = () => container.remove({ force: true }).catch(() => undefined);
  try {
    await container.start();
    const { NetworkSettings } = await container.inspect();
    const port = NetworkSettings.Ports["3000/tcp"]?.[0]?.HostPort ?? "";
    const browser = await vi.waitFor(() => chromium.connect(`ws://127.0.0.1:${port}${wsPath}`), {
      timeout: 30_000,
      interval: 250,
    });
    return {
      browser,
      async close() {
        await browser.close();
        await remove();
      },
    };
  } catch (error) {
    await remove();
    throw error;
  }
}
