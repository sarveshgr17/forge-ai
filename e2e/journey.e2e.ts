import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import pg from "pg";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { services } from "../tests/infra/config.ts";
import { lines, openBrowser, openContext, typeCode } from "./browser.ts";
import { type Instance, startInstance } from "./instance.ts";
import { docker, resourcesOf, routeOf } from "./stack.ts";

const db = new pg.Client({ connectionString: services.databaseUrl });
const redis = new Redis(services.redisUrl);
const WAIT = { timeout: 30_000, interval: 250 };
let instance: Instance;
let browser: Browser;
let closeBrowser: () => Promise<void>;

beforeAll(async () => {
  await db.connect();
  instance = await startInstance();
  ({ browser, close: closeBrowser } = await openBrowser(instance.webHost));
});
afterAll(async () => {
  await closeBrowser();
  await instance.close();
  redis.disconnect();
  await db.end();
});

/** The tokens of all turns in a project. The web app shows only a share of the limit. */
async function chargedTo(projectId: string): Promise<number> {
  const { rows } = await db.query<{ sum: number }>(`SELECT SUM("chargedTokens")::int AS "sum" FROM "UsageLog" WHERE "projectId" = $1`, [projectId]);
  return rows[0]?.sum ?? 0;
}

/** Signs up, and creates a project. */
async function openBakery(page: Page): Promise<void> {
  await page.goto("/signup");
  await page.getByLabel("Name").fill("Ada");
  await page.getByLabel("Email").fill(`e2e-${randomUUID()}@example.com`);
  await page.getByLabel("Password", { exact: true }).fill(randomUUID());
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Name").fill("Bakery");
  await page.getByRole("button", { name: "Create" }).click();
  await lines(page).getByText("function").first().waitFor();
}

it("from signing up to a preview that ends by itself, with the AI writing the app", async () => {
  const page = await (await openContext(browser)).newPage();
  await openBakery(page);
  const projectId = /projects\/([^/?]+)/.exec(page.url())?.[1] ?? "";

  /** One turn of the conversation. Returns what the model wrote into the app: the time. */
  const chat = async (message: string, version: number) => {
    const before = await lines(page).innerText();
    await page.getByRole("textbox", { name: "Message" }).fill(message);
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByText(`Version ${String(version)}`, { exact: true }).waitFor();
    return vi.waitFor(async () => {
      const code = await lines(page).innerText();
      const written = /<p>(\d{4}-[^<]+Z)<\/p>/.exec(code)?.[1];
      if (written === undefined || code === before) throw new Error(`Not updated: ${code}`);
      return written;
    }, WAIT);
  };
  const first = await chat("Build a bakery", 2);
  const second = await chat("Make it nicer", 3);
  expect(second).not.toBe(first);
  await vi.waitFor(async () => {
    expect(await page.getByText("I have updated the app.", { exact: true }).count()).toBe(2);
    expect(await page.getByText("Updated 1 file · Snapshot v2", { exact: true }).count()).toBe(1);
    expect(await page.getByText("Updated 1 file · Snapshot v3", { exact: true }).count()).toBe(1);
    // Of the latest turn only, because it is not saved.
    expect(await page.getByText("Thought", { exact: true }).count()).toBe(1);
  }, WAIT);

  // Only the chat scrolls, however long it is, and never the page around it.
  await page.setViewportSize({ width: 1400, height: 400 });
  expect(await page.evaluate("document.documentElement.scrollHeight - document.documentElement.clientHeight")).toBe(0);
  await page.setViewportSize({ width: 1400, height: 900 });

  const mine = `mine-${randomUUID()}`;
  await typeCode(page, `export default function App() { return <p>${mine}</p>; }`);
  await page.keyboard.press("ControlOrMeta+s");
  await page.getByText("Version 4", { exact: true }).waitFor();

  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Restore version 2" }).click();
  await page.getByRole("dialog").getByText("Version 5", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await vi.waitFor(async () => { expect(await lines(page).innerText()).toContain(first); }, WAIT);

  // The preview shows what the model wrote in the first turn.
  await page.getByRole("tab", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Run preview" }).click();
  const frame = page.getByTitle("Preview", { exact: true });
  await frame.waitFor({ timeout: 120_000 });
  await page.frameLocator('iframe[title="Preview"]').getByText(first).waitFor();
  const slug = new URL((await frame.getAttribute("src")) ?? "").hostname.split(".")[0] ?? "";
  const sessionId = (await routeOf(redis, slug))?.sessionId ?? "";
  expect(await resourcesOf(sessionId)).not.toEqual([]);

  // Two turns of two steps, of 960 tokens each in scripts/fake-gemini.ts.
  await page.goto("/billing");
  await page.getByText("<1% of the daily limit", { exact: true }).waitFor();
  expect(await chargedTo(projectId)).toBe(3840);

  // As if 30 minutes had passed. Nobody has the preview open now, so nothing extends them.
  await vi.waitFor(async () => {
    await db.query(`UPDATE "SandboxSession" SET "expiresAt" = now() WHERE "id" = $1 AND "endedAt" IS NULL`, [sessionId]);
    expect(await resourcesOf(sessionId)).toEqual([]);
  }, { timeout: 90_000, interval: 1000 }); // the runner looks every minute
  const { rows } = await db.query(`SELECT "status" FROM "SandboxSession" WHERE "id" = $1`, [sessionId]);
  expect(rows).toEqual([{ status: "EXPIRED" }]);
  expect(await routeOf(redis, slug)).toBeUndefined();
  await page.goto(`/projects/${projectId}`);
  await page.getByRole("tab", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Run preview" }).waitFor();

  await page.getByRole("button", { name: "Actions for Bakery" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete project" }).click();
  await page.getByText("No projects yet").waitFor();
});

it("a message that thinks really builds the app, and repairs it before it is saved", async () => {
  const sandboxes = async () =>
    (await docker.listContainers({ all: true, filters: { label: ["forge.session"] } })).map(({ Id }) => Id).sort();
  const before = await sandboxes();
  const page = await (await openContext(browser)).newPage();
  await openBakery(page);
  const projectId = /projects\/([^/?]+)/.exec(page.url())?.[1] ?? "";
  await page.getByRole("button", { name: "Think · 3 left today" }).click();
  await page.getByRole("textbox", { name: "Message" }).fill("Build a bakery [broken]");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByText("Building the app to check it…").waitFor();

  // Two npm installs and builds, in sandboxes.
  const activity = page.getByRole("button", { name: "Activity: Updated 1 file · Snapshot v2" });
  await activity.waitFor({ timeout: 150_000 });
  await vi.waitFor(async () => {
    // It closes again when the saved turn takes the place of the running one.
    if ((await activity.getAttribute("aria-expanded")) === "false") await activity.click();
    expect(await page.getByText("The app did not build", { exact: true }).count()).toBe(1);
    expect(await page.getByText("The app builds", { exact: true }).count()).toBe(1);
  }, WAIT);
  // Two steps, and two more for the fix, of 960 tokens each.
  await page.getByText("<1% of daily limit", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Think · 2 left today" }).waitFor();
  const code = await lines(page).innerText();
  expect(code).toMatch(/<p>\d{4}-/);
  expect(code).not.toContain("notDefined");

  // The same from the server.
  await page.reload();
  await activity.click();
  await page.getByText("The app builds", { exact: true }).waitFor();
  await page.goto("/billing");
  await page.getByText("<1% of the daily limit", { exact: true }).waitFor();
  expect(await chargedTo(projectId)).toBe(3840);
  await page.getByText("1 of 3", { exact: true }).waitFor();
  await vi.waitFor(async () => { expect(await sandboxes()).toEqual(before); }, WAIT);
});
