// @vitest-environment node
// Node has the real Web Locks and BroadcastChannel, which jsdom lacks. Each `createAuth` here is
// one browser tab; they share the cookie jar and the server below.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../src/lib/api.ts";
import { type Auth, createAuth } from "../src/lib/auth.ts";

const USER = {
  id: "0199b2a0-0000-7000-8000-000000000001",
  email: "ada@example.com",
  name: "Ada",
  createdAt: "2026-01-01T00:00:00.000Z", isEmailVerified: true,
};

/** Like the API: every refresh token works once, and using one again ends the session (D19). */
function createBrowser() {
  let count = 0;
  let cookie: string | undefined;
  let valid: string | undefined;
  const accessTokens = new Set<string>();
  const refreshes: string[] = [];
  let isDown = false;

  const json = (status: number, body: object) => Response.json(body, { status });
  const refused = (code = "UNAUTHENTICATED") => json(401, { error: { code, message: "Sign in again" } });
  const issue = (user = USER) => {
    valid = `refresh-${String(++count)}`;
    const accessToken = `access-${String(count)}`;
    accessTokens.add(accessToken);
    return { accessToken, user, cookie: valid };
  };

  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input as string;
    const sent = cookie; // the browser attaches it now, and stores a new one with the answer
    await Promise.resolve();
    if (isDown) throw new TypeError("Failed to fetch");
    if (url === "/api/auth/refresh") {
      refreshes.push(sent ?? "none");
      const isReused = sent !== valid;
      const session = isReused || sent === undefined ? undefined : issue();
      if (!session) valid = undefined;
      await new Promise((resolve) => { setImmediate(resolve); });
      cookie = session?.cookie;
      return session ? json(200, { user: session.user, accessToken: session.accessToken }) : refused();
    }
    if (url === "/api/auth/login") {
      const { email, password } = JSON.parse(init?.body as string) as Record<string, string>;
      if (password !== "right") return refused("INVALID_CREDENTIALS");
      const session = issue(email === USER.email ? USER : { ...USER, id: randomUUID() });
      cookie = session.cookie;
      return json(200, { user: session.user, accessToken: session.accessToken });
    }
    if (url === "/api/auth/logout") {
      cookie = valid = undefined;
      return new Response(null, { status: 204 });
    }
    const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    return accessTokens.has(token) ? json(200, { token }) : refused();
  });

  const name = `test-${randomUUID()}`;
  const tabs: Auth[] = [];
  return {
    fetch,
    refreshes,
    expireAccessTokens: () => { accessTokens.clear(); },
    setDown: (value: boolean) => { isDown = value; },
    openTab(options: { locks?: undefined } = {}) {
      const auth = createAuth({ fetch, name, ...options });
      tabs.push(auth);
      return { auth, api: createApi(auth, fetch) };
    },
    close: () => { for (const tab of tabs) tab.close(); },
  };
}

const browsers: ReturnType<typeof createBrowser>[] = [];
function browser() {
  const created = createBrowser();
  browsers.push(created);
  return created;
}
afterEach(() => {
  for (const one of browsers.splice(0)) one.close();
});

const login = { email: USER.email, password: "right" };

describe("one tab", () => {
  it("starts by asking for a session, and is signed out without a cookie", async () => {
    const { auth } = browser().openTab();
    expect(auth.getState()).toEqual({ status: "loading" });
    await auth.refresh();
    expect(auth.getState()).toEqual({ status: "signed-out" });
  });

  it("parallel requests that all get 401 cause one refresh, and are then repeated", async () => {
    const chrome = browser();
    const { auth, api } = chrome.openTab();
    await auth.login(login);
    chrome.expireAccessTokens();
    const responses = await Promise.all(Array.from({ length: 8 }, () => api.request("/api/projects")));
    expect(responses.map(({ status }) => status)).toEqual(Array(8).fill(200));
    expect(chrome.refreshes).toHaveLength(1);
  });

  it("a request that fails late with an old token uses the new one, without another refresh", async () => {
    const chrome = browser();
    const { auth, api } = chrome.openTab();
    await auth.login(login);
    const old = auth.getState();
    chrome.expireAccessTokens();
    await api.request("/api/projects");
    if (old.status !== "signed-in") throw new Error("Not signed in");
    await auth.refresh(old.session.accessToken);
    expect(chrome.refreshes).toHaveLength(1);
  });

  it("a new request does not keep an expired one from getting a new token", async () => {
    const chrome = browser();
    const { auth } = chrome.openTab();
    await auth.login(login);
    const state = auth.getState();
    if (state.status !== "signed-in") throw new Error("Not signed in");
    const old = state.session.accessToken;
    const [, next] = await Promise.all([auth.refresh(), auth.refresh(old)]);
    expect(next?.accessToken).not.toBe(old);
  });

  it("signs out when the session has ended, and does not repeat the request forever", async () => {
    const chrome = browser();
    const { auth, api } = chrome.openTab();
    await auth.login(login);
    await chrome.fetch("/api/auth/logout"); // behind this tab's back
    chrome.expireAccessTokens();
    await expect(api.request("/api/projects")).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(auth.getState()).toEqual({ status: "signed-out" });
  });

  it("stays signed in when the server cannot be reached", async () => {
    const chrome = browser();
    const { auth } = chrome.openTab();
    await auth.login(login);
    chrome.setDown(true);
    await expect(auth.refresh()).resolves.toBeDefined(); // it has a session already
    const { session } = auth.getState() as { session: { accessToken: string } };
    await expect(auth.refresh(session.accessToken)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(auth.getState().status).toBe("signed-in");
    chrome.setDown(false);
    await auth.refresh(session.accessToken);
    expect(auth.getState().status).toBe("signed-in");
  });

  it("says so when the first refresh cannot reach the server", async () => {
    const chrome = browser();
    const { auth } = chrome.openTab();
    chrome.setDown(true);
    await expect(auth.refresh()).rejects.toThrow();
    expect(auth.getState()).toMatchObject({ status: "unreachable", message: expect.stringContaining("Could not reach") as string });
  });

  it("a wrong password is an error, not a reason to refresh", async () => {
    const chrome = browser();
    const { auth } = chrome.openTab();
    await expect(auth.login({ ...login, password: "wrong" })).rejects.toMatchObject({
      code: "INVALID_CREDENTIALS",
    });
    expect(chrome.refreshes).toEqual([]);
  });

  it("refreshes once at a time even where Web Locks are missing", async () => {
    const chrome = browser();
    const { auth } = chrome.openTab({ locks: undefined });
    await auth.login(login);
    const state = auth.getState();
    if (state.status !== "signed-in") throw new Error("Not signed in");
    const { accessToken } = state.session;
    await Promise.all([auth.refresh(accessToken), auth.refresh(accessToken)]);
    expect(chrome.refreshes).toHaveLength(1);
  });
});

describe("several tabs", () => {
  it("never send the same refresh token twice, so nobody is signed out", async () => {
    const chrome = browser();
    const tabs = Array.from({ length: 5 }, () => chrome.openTab());
    await tabs[0]?.auth.login(login);
    await Promise.all(tabs.map(({ auth }) => auth.refresh()));

    for (let round = 0; round < 5; round++) {
      chrome.expireAccessTokens();
      const responses = await Promise.all(tabs.map(({ api }) => api.request("/api/projects")));
      expect(responses.every(({ ok }) => ok)).toBe(true);
    }
    expect(new Set(chrome.refreshes).size).toBe(chrome.refreshes.length);
    expect(tabs.every(({ auth }) => auth.getState().status === "signed-in")).toBe(true);
  });

  it("share a new access token instead of each fetching one", async () => {
    const chrome = browser();
    const [a, b] = [chrome.openTab(), chrome.openTab()];
    await a.auth.login(login);
    await vi.waitFor(() => { expect(b.auth.getState()).toEqual(a.auth.getState()); });
    expect(b.auth.getState().status).toBe("signed-in");
    expect(chrome.refreshes).toEqual([]);
  });

  it("sign out together", async () => {
    const chrome = browser();
    const [a, b] = [chrome.openTab(), chrome.openTab()];
    await a.auth.login(login);
    await vi.waitFor(() => { expect(b.auth.getState().status).toBe("signed-in"); });
    await b.auth.logout();
    expect(b.auth.getState()).toEqual({ status: "signed-out" });
    await vi.waitFor(() => { expect(a.auth.getState()).toEqual({ status: "signed-out" }); });
  });

  it("a request is not repeated as another user", async () => {
    const chrome = browser();
    const [a, b] = [chrome.openTab(), chrome.openTab()];
    await a.auth.login(login);
    chrome.expireAccessTokens();
    const pending = a.api.request("/api/projects", { method: "DELETE" });
    await b.auth.login({ email: "eve@example.com", password: "right" });
    await pending.then(
      // It was repeated before the other user signed in.
      () => { expect(chrome.refreshes).toHaveLength(1); },
      (error: unknown) => { expect(error).toMatchObject({ code: "UNAUTHENTICATED" }); },
    );
  });
});
