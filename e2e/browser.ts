import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright";
import { expect, onTestFinished, vi } from "vitest";
import { docker, webOrigin } from "./stack.ts";

// Through `playwright`, because pnpm does not let us see its own dependency.
const require = createRequire(createRequire(import.meta.url).resolve("playwright"));
const core = dirname(require.resolve("playwright-core/package.json"));
const { version } = require(join(core, "package.json")) as { version: string };
const IMAGE = `mcr.microsoft.com/playwright:v${version}-noble`;

/** The names that a user's browser finds on this machine, by the containers that serve them. */
const hosts = (web: string) => `MAP *.preview.localhost preview-proxy:3002, MAP *.apps.localhost preview-proxy:3002, MAP localhost ${web}`;

/** Runs in the container. The host's Playwright then drives the browser over a WebSocket. */
const serve = (wsPath: string, web: string) => `
  require("/playwright").chromium.launchServer({
    host: "0.0.0.0", port: 3000, wsPath: ${JSON.stringify(wsPath)},
    args: [${JSON.stringify(`--host-resolver-rules=${hosts(web)}`)}],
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
 * `web` is the Nginx that it finds at the web app's address.
 */
export async function openBrowser(web = "web:8080"): Promise<{ browser: Browser; close: () => Promise<void> }> {
  await pullImage();
  const wsPath = `/${randomUUID()}`;
  const container = await docker.createContainer({
    Image: IMAGE,
    Cmd: ["node", "-e", serve(wsPath, web)],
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

/** A browser of its own, which fails the test if a page has crashed. */
export async function openContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL: webOrigin, viewport: { width: 1400, height: 900 } });
  context.setDefaultTimeout(15_000);
  const errors: Error[] = [];
  context.on("weberror", (error) => { errors.push(error.error()); });
  onTestFinished(async () => {
    await context.close();
    expect(errors).toEqual([]);
  });
  return context;
}

export const lines = (page: Page) => page.locator(".monaco-editor .view-lines");

/** Replaces what is in Monaco by typing, as a user would. */
export async function typeCode(page: Page, text: string): Promise<void> {
  await lines(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
}
