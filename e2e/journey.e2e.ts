import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import pg from "pg";
import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { services } from "../tests/infra/config.ts";
import { lines, openBrowser, openContext, typeCode } from "./browser.ts";
import { type Instance, startInstance } from "./instance.ts";
import { resourcesOf, routeOf } from "./stack.ts";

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

it("from signing up to a preview that ends by itself, with the AI writing the app", async () => {
  const page = await (await openContext(browser)).newPage();
  await page.goto("/signup");
  await page.getByLabel("Name").fill("Ada");
  await page.getByLabel("Email").fill(`e2e-${randomUUID()}@example.com`);
  await page.getByLabel("Password").fill(randomUUID());
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Name").fill("Bakery");
  await page.getByRole("button", { name: "Create" }).click();
  await lines(page).getByText("function").first().waitFor();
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
    expect(await page.getByText("Saved as a new version.", { exact: true }).count()).toBe(2);
  }, WAIT);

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
  await page.getByText("3,840 of 1,000,000", { exact: true }).waitFor();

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
