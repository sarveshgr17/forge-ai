import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { publishStateSchema } from "../packages/shared/src/index.ts";
import { openBrowser, openContext } from "./browser.ts";
import { apiUrl, askPreview, cookieOf, signUp, webOrigin } from "./stack.ts";

const MAILPIT = `http://127.0.0.1:${process.env.MAILPIT_PORT ?? "8025"}`;
const WAIT = { timeout: 15_000, interval: 250 };

/** The token in the newest email to an address with this subject. */
const tokenFor = (email: string, subject: RegExp) =>
  vi.waitFor(async () => {
    const found = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const { messages } = (await found.json()) as { messages: { ID: string; Subject: string }[] };
    const id = messages.find(({ Subject }) => subject.test(Subject))?.ID;
    if (id === undefined) throw new Error("The email has not arrived");
    const { Text } = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as { Text: string };
    const token = /https?:\/\/\S+#(\S+)/.exec(Text)?.[1];
    if (token === undefined) throw new Error(`No link: ${Text}`);
    expect(Text).toContain(webOrigin);
    return token;
  }, WAIT);

const post = (path: string, body: object) =>
  fetch(apiUrl + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Uses every part of the client, so that building it also checks its types. */
const APP = `import { useEffect, useState } from "react";
import { auth, collection, type Item, type User } from "./lib/forge";

const todos = collection<{ title: string; done: boolean }>("todos");

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [items, setItems] = useState<Item<{ title: string; done: boolean }>[]>([]);
  useEffect(() => { void auth.me().then(setUser); }, []);
  const add = async () => {
    const item = await todos.add({ title: "Buy milk", done: false });
    await todos.update(item.id, { done: true });
    setItems(await todos.list({ limit: 10 }));
  };
  const enter = async () => { setUser(await auth.signUp({ email: "a@b.test", password: "long enough" })); };
  return <main onClick={() => { void (user ? add() : enter()); }}>{items.length}</main>;
}
`;

it("confirms an address, and lets somebody back in who forgot their password", async () => {
  const user = await signUp();
  const { id } = await user.createProject();
  const refused = await user.call("POST", `/api/projects/${id}/chat/stream`, { message: "Hi" });
  expect(refused.status).toBe(403);
  expect(await refused.text()).toContain("EMAIL_NOT_VERIFIED");
  expect((await user.call("POST", `/api/projects/${id}/publish`)).status).toBe(403);
  const token = await tokenFor(user.email, /Confirm/);
  expect((await post("/api/auth/verify-email", { token })).status).toBe(204);

  expect((await post("/api/auth/forgot-password", { email: user.email })).status).toBe(202);
  const reset = await tokenFor(user.email, /password/i);
  const password = "a whole new password";
  expect((await post("/api/auth/reset-password", { token: reset, password })).status).toBe(204);
  expect((await post("/api/auth/login", { email: user.email, password: user.password })).status).toBe(401);
  const back = await post("/api/auth/login", { email: user.email, password });
  expect(back.status).toBe(200);
  expect(await back.text()).toContain('"isEmailVerified":true');
  await user.call("DELETE", `/api/projects/${id}`);
});

it("publishes an app with a database and accounts, which anybody can use", async () => {
  const user = await signUp();
  await post("/api/auth/verify-email", { token: await tokenFor(user.email, /Confirm/) });
  const { id } = await user.createProject();
  const client = await readFile(join(import.meta.dirname, "../apps/api/templates/backend/forge.ts"), "utf8");
  await user.saveFile(id, "src/lib/forge.ts", client);
  await user.saveFile(id, "forge.data.json", JSON.stringify({ collections: { todos: { access: "private" } } }));
  await user.saveFile(id, "src/App.tsx", APP);

  const url = `/api/projects/${id}/publish`;
  const publish = async () => {
    expect((await user.call("POST", url)).status).toBe(202);
    await (await user.call("GET", `${url}/stream`)).text(); // ends when it is over
    const state = publishStateSchema.parse(await (await user.call("GET", url)).json());
    return { ...state, site: state.live?.url ?? "" };
  };
  const { latest, site } = await publish();
  expect(latest, JSON.stringify(latest)).toMatchObject({ status: "READY" });

  // No Forge account, no cookie.
  const page = await askPreview(`${site}/`);
  expect(page).toMatchObject({ status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(page.body)?.[1] ?? "";
  const code = await askPreview(site + script);
  expect(code.status).toBe(200);
  expect(code.headers["cache-control"]).toContain("immutable");
  expect(code.body).toContain("Buy milk");
  expect((await askPreview(`${site}/some/page`)).body).toBe(page.body);

  const ask = (method: string, path: string, body?: object, cookie = "") =>
    askPreview(`${site}/__forge/api/${path}`, {
      method,
      headers: { origin: site, cookie, ...(body && { "content-type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
  const people = [];
  for (const email of ["bob@example.com", "eve@example.com"]) {
    const answer = await ask("POST", "auth/sign-up", { email, password: "long enough" });
    expect(answer.status, answer.body).toBe(201);
    people.push(cookieOf(answer));
  }
  const [bob, eve] = people;
  expect((await ask("POST", "data/todos", { data: { title: "Buy milk" } }, bob)).status).toBe(201);
  expect((await ask("GET", "data/todos", undefined, bob)).body).toContain("Buy milk");
  expect((await ask("GET", "data/todos", undefined, eve)).body).toBe("[]");
  expect((await ask("GET", "data/todos")).status).toBe(401);

  // In a real browser, which decides for itself whether to keep our cookie.
  const { browser, close } = await openBrowser();
  onTestFinished(close);
  const visitor = await (await openContext(browser)).newPage();
  await visitor.goto(site);
  const signedUp = visitor.waitForResponse((response) => response.url().endsWith("/auth/sign-up"));
  await visitor.getByRole("main").click();
  expect((await signedUp).status()).toBe(201);
  await visitor.reload();
  const answer = await visitor.evaluate(`fetch("/__forge/api/auth/me").then((response) => response.text())`);
  expect(answer).toContain("a@b.test");
  expect(await visitor.evaluate("document.cookie")).toBe("");

  // The preview is separate, and the owner sees both.
  const data = async (environment: string) =>
    (await user.call("GET", `/api/projects/${id}/data?environment=${environment}`)).json();
  expect(await data("LIVE")).toMatchObject({ users: 3, collections: [{ name: "todos", count: 1 }] });
  expect(await data("PREVIEW")).toMatchObject({ users: 0, collections: [{ name: "todos", count: 0 }] });
  const preview = await user.openPreview(id);
  const inPreview = (cookie: string) => askPreview(`${preview.origin}/__forge/api/auth/me`, { headers: { cookie } });
  expect((await inPreview("")).status).toBe(401);
  expect(await inPreview(preview.cookie)).toMatchObject({ status: 200, body: '{"user":null}' });

  // A version that does not build changes nothing for visitors.
  await user.saveFile(id, "src/App.tsx", "export default function App() { return missing; }\n");
  const failed = await publish();
  expect(failed.latest).toMatchObject({ status: "FAILED", error: expect.stringContaining("missing") as string });
  expect((await askPreview(`${site}/`)).status).toBe(200);

  expect((await user.call("DELETE", `/api/projects/${id}`)).status).toBe(204);
  expect((await askPreview(`${site}/`)).status).toBe(404);
});
