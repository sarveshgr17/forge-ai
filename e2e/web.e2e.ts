import { randomUUID } from "node:crypto";
import pg from "pg";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { services } from "../tests/infra/config.ts";
import { lines, openBrowser, openContext, typeCode } from "./browser.ts";
import { signUp, tokenFor, type User } from "./stack.ts";

const db = new pg.Client({ connectionString: services.databaseUrl });
const WAIT = { timeout: 30_000, interval: 250 };
let browser: Browser;
let close: (() => Promise<void>) | undefined;

beforeAll(async () => {
  await db.connect();
  ({ browser, close } = await openBrowser());
});
afterAll(async () => {
  await close?.();
  await db.end();
});

const newContext = () => openContext(browser);

async function signIn(page: Page, { email, password }: User, path = "/dashboard"): Promise<void> {
  await page.goto(path);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

it("keeps the theme after a reload, and only the page's content scrolls", async () => {
  const user = await signUp();
  const page = await (await newContext()).newPage();
  await signIn(page, user, "/settings");
  const saved = page.waitForResponse((response) => response.url().endsWith("/preferences") && response.request().method() === "PATCH");
  await page.locator("label", { hasText: "Dark" }).click();
  expect((await saved).status()).toBe(200);
  expect(await page.evaluate("document.documentElement.scrollHeight - window.innerHeight")).toBe(0);
  await page.reload();
  await page.locator("html.dark").waitFor();
});

const contentOf = async (user: User, projectId: string, path = "src/App.tsx") => {
  const url = `/api/projects/${projectId}/files/content?path=${encodeURIComponent(path)}`;
  return ((await (await user.call("GET", url)).json()) as { content: string }).content;
};
const appWith = (marker: string) => `export default function App() { return <p>${marker}</p>; }`;

it("signs up, creates a project, edits it, runs a private preview, and restores a version", async () => {
  const context = await newContext();
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("link", { name: "Create an account" }).click();
  await page.getByLabel("Name").fill("Ada");
  const email = `e2e-${randomUUID()}@example.com`;
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(randomUUID());
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByText(/Confirm your email address/).waitFor();
  await page.goto(`/verify-email#${await tokenFor(email, /Confirm/)}`);
  await page.getByRole("heading", { name: "Email confirmed" }).waitFor();
  await page.getByRole("link", { name: "Go to your projects" }).click();
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Name").fill("Bakery");
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("heading", { name: "Bakery" }).waitFor();
  await vi.waitFor(async () => { expect(await lines(page).innerText()).toContain("function"); }, WAIT);

  // An edit, saved with the keyboard.
  const first = `first-${randomUUID()}`;
  await typeCode(page, appWith(first));
  await page.keyboard.press("ControlOrMeta+s");
  await page.getByText("Version 2", { exact: true }).waitFor();

  // The session and the edit survive a reload, but no token is where a script could find it.
  await page.reload();
  await vi.waitFor(async () => { expect(await lines(page).innerText()).toContain(first); }, WAIT);
  const stored = await page.evaluate<string>("JSON.stringify([localStorage, sessionStorage, document.cookie])");
  expect(stored).not.toMatch(/eyJ|forge_refresh/);
  const cookies = await context.cookies();
  expect(cookies).toEqual([
    expect.objectContaining({ name: "forge_refresh", httpOnly: true, secure: true, sameSite: "Lax" }),
  ]);

  await page.getByRole("tab", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Run preview" }).click();
  await page.getByRole("list", { name: "Deploy progress" }).waitFor();
  const frame = page.getByTitle("Preview", { exact: true });
  await frame.waitFor({ timeout: 120_000 });
  expect(await frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-same-origin");
  const app = page.frameLocator('iframe[title="Preview"]');
  await app.getByText(first).waitFor();

  // An edit reaches the preview on its own.
  const second = `second-${randomUUID()}`;
  await page.getByRole("tab", { name: "Code" }).click();
  await typeCode(page, appWith(second));
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText("Version 3", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "Preview" }).click();
  await app.getByText(second).waitFor();

  // A new ticket opens it again. The old one is used up.
  const source = await frame.getAttribute("src");
  await page.getByRole("button", { name: "Reload preview" }).click();
  await vi.waitFor(async () => { expect(await frame.getAttribute("src")).not.toBe(source); }, WAIT);
  await app.getByText(second).waitFor();

  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Restore version 2" }).click();
  await page.getByRole("dialog").getByText("Version 4", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  // So does a restored version.
  await app.getByText(first).waitFor();
  await page.getByRole("button", { name: "Stop preview" }).click();
  await page.getByRole("button", { name: "Run preview" }).waitFor();
  await page.getByRole("tab", { name: "Code" }).click();
  await vi.waitFor(async () => { expect(await lines(page).innerText()).toContain(first); }, WAIT);

  await page.getByRole("button", { name: "Actions for Bakery" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete project" }).click();
  await page.getByText("No projects yet").waitFor();
});

it("Ctrl+S saves the very first edit, however soon it comes", async () => {
  const user = await signUp();
  const page = await (await newContext()).newPage();
  await signIn(page, user);
  // Several, because the edit was lost in only about half of the projects.
  for (let round = 1; round <= 6; round++) {
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Name").fill(`Round ${String(round)}`);
    await page.getByRole("button", { name: "Create" }).click();
    await lines(page).getByText("function").first().waitFor();
    await typeCode(page, appWith("saved"));
    await page.keyboard.press("ControlOrMeta+s");
    await page.getByText("Version 2", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Account" }).click();
    await page.getByRole("menuitem", { name: "Home" }).click();
  }
});

it("tabs that refresh at the same moment all stay signed in, and sign out together", async () => {
  const user = await signUp();
  const context = await newContext();
  const pages = await Promise.all(Array.from({ length: 4 }, () => context.newPage()));
  const [page] = pages;
  if (!page) throw new Error("No page");
  await signIn(page, user);
  await page.getByRole("heading", { name: /^Ready to build/ }).waitFor();

  const answers: number[] = [];
  context.on("response", (response) => {
    if (response.url().endsWith("/api/auth/refresh")) answers.push(response.status());
  });
  // Every page starts without a token.
  await Promise.all(pages.map((one) => one.goto("/billing")));
  await Promise.all(pages.map((one) => one.getByRole("heading", { name: "Plan and usage" }).waitFor()));
  expect(answers.length).toBeGreaterThan(0);
  expect(answers.every((status) => status === 200)).toBe(true);
  // With a token used twice, the API would have ended the session (D19).
  await page.reload();
  await page.getByText(/Payments are switched off/).waitFor();
  await page.getByText("0% of the daily limit").waitFor();

  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await Promise.all(pages.map((one) => one.getByRole("heading", { name: "Sign in" }).waitFor()));
});

it("keeps the user's text when somebody else has saved first", async () => {
  const user = await signUp();
  const project = await user.createProject();
  const page = await (await newContext()).newPage();
  await signIn(page, user, `/projects/${project.id}`);
  await vi.waitFor(async () => { expect(await lines(page).innerText()).toContain("function"); }, WAIT);

  await typeCode(page, appWith("mine"));
  await user.saveFile(project.id, "src/App.tsx", appWith("theirs"));
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText(/^This file was changed/).waitFor();
  expect(await lines(page).innerText()).toContain("mine");
  expect(await contentOf(user, project.id)).toBe(appWith("theirs"));

  await page.getByRole("button", { name: "Save my version" }).click();
  await page.getByText("Version 3", { exact: true }).waitFor();
  expect(await contentOf(user, project.id)).toBe(appWith("mine"));
  await user.call("DELETE", `/api/projects/${project.id}`);
});

it("a viewer sees the saved conversation and the code, and can change nothing", async () => {
  const [owner, viewer] = await Promise.all([signUp(), signUp()]);
  const project = await owner.createProject();
  const added = await owner.call("POST", `/api/projects/${project.id}/members`, {
    email: viewer.email, role: "VIEWER",
  });
  expect(added.status).toBe(201);
  // As a finished turn leaves it. A real one would need a key for the model.
  await db.query(
    `INSERT INTO "ChatMessage" ("id", "projectId", "turnId", "seq", "role", "status", "content")
     VALUES (gen_random_uuid(), $1, $2, 1, 'USER', 'COMPLETED', 'Build a bakery'),
            (gen_random_uuid(), $1, $2, 2, 'ASSISTANT', 'COMPLETED', 'Here is your bakery.')`,
    [project.id, randomUUID()],
  );

  const page = await (await newContext()).newPage();
  await signIn(page, viewer, `/projects/${project.id}`);
  await page.getByText("Build a bakery").waitFor();
  await page.getByText("Here is your bakery.").waitFor();
  await page.reload();
  await page.getByText("Here is your bakery.").waitFor();
  await vi.waitFor(async () => { expect(await lines(page).innerText()).toContain("function"); }, WAIT);

  const before = await lines(page).innerText();
  await lines(page).click();
  await page.keyboard.type("nope");
  expect(await lines(page).innerText()).toBe(before);
  expect(await page.getByRole("button", { name: "Save" }).count()).toBe(0);
  expect(await page.getByRole("textbox", { name: "Message" }).count()).toBe(0);
  await page.getByRole("tab", { name: "Preview" }).click();
  await page.getByText("This project has no running preview.").waitFor();
  expect(await page.getByRole("button", { name: "Run preview" }).count()).toBe(0);
  await owner.call("DELETE", `/api/projects/${project.id}`);
});
