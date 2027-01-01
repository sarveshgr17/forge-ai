import { describe, expect, it } from "vitest";
import { createAppCookie, createCookies } from "../src/cookie.ts";
import { env, originOf, signTicket, startProxy } from "./helpers.ts";

const attributesOf = (cookie = "") => cookie.split("; ").slice(1).sort();

describe("the preview cookie", () => {
  it("belongs to one host, works in an iframe, and is out of reach of scripts", async () => {
    const { open, slug } = await startProxy();
    const { headers } = await open(await signTicket(slug));
    expect(headers["set-cookie"]).toHaveLength(1);
    // No Domain, so that other previews never get it.
    expect(attributesOf(headers["set-cookie"]?.[0])).toEqual([
      "HttpOnly", "Max-Age=3600", "Partitioned", "Path=/", "SameSite=None", "Secure",
    ]);
  });

  it("has the __Host- prefix on https, so that no other preview can set it", async () => {
    const { open, slug } = await startProxy({ overrides: { PREVIEW_URL: "https://preview.test" } });
    const { headers } = await open(await signTicket(slug), { host: `${slug}.preview.test` });
    expect(headers["set-cookie"]?.[0]).toMatch(/^__Host-forge_preview=/);
  });

  it("is needed for every path", async () => {
    const { send, seen } = await startProxy();
    for (const path of ["/", "/src/App.tsx", "/@vite/client", "/favicon.ico"]) {
      expect((await send(path)).status).toBe(401);
    }
    expect((await send("/", { method: "POST", body: "x" })).status).toBe(401);
    expect(seen).toEqual([]);
  });

  it("for one preview does not open another", async () => {
    const { send, signIn, addRoute, slug, seen } = await startProxy();
    const other = await addRoute();
    const cookie = await signIn(other.slug);
    expect((await send("/", { headers: { cookie } })).status).toBe(401);
    expect(seen).toEqual([]);
    const host = new URL(originOf(other.slug)).host;
    expect((await send("/", { host, headers: { cookie } })).status).toBe(200);
    expect((await send("/", { host, headers: { cookie: await signIn(slug) } })).status).toBe(401);
  });

  it("cannot be forged, and a ticket is not a cookie", async () => {
    const { send, slug, signIn } = await startProxy();
    const cookie = await signIn();
    const ticket = await signTicket(slug);
    const values = [`${cookie}x`, `forge_preview=${ticket}`, "forge_preview=", "forge_preview", "a=b"];
    for (const value of values) {
      expect((await send("/", { headers: { cookie: value } })).status, value).toBe(401);
    }
  });

  it("still works next to a bad one with the same name", async () => {
    const { send, signIn } = await startProxy();
    const cookie = `forge_preview=planted; ${await signIn()}`;
    expect((await send("/", { headers: { cookie } })).status).toBe(200);
  });
});

describe("createCookies", () => {
  const start = () => createCookies({ secret: env.PREVIEW_SECRET, baseUrl: env.PREVIEW_URL });
  const slug = "a".repeat(24);
  const user = "0193f0e0-7c00-7000-8000-000000000000";

  it("a cookie ends after an hour", async () => {
    const cookies = start();
    const issue = async (now: Date) =>
      (await cookies.issue({ slug, userId: user }, now)).split(";", 1)[0];
    const HOUR = 3_600_000;
    const until = await cookies.verify(await issue(new Date()), slug);
    expect(until?.getTime()).toBeGreaterThan(Date.now() + HOUR - 5000);
    expect(await cookies.verify(await issue(new Date(Date.now() - HOUR - 1000)), slug)).toBeUndefined();
  });

  it("removes only its own cookies", () => {
    const { strip } = start();
    expect(strip("a=1; forge_preview=x; b=2")).toBe("a=1; b=2");
    expect(strip("forge_preview=x;a=1;__Host-forge_preview=y; forge_preview=z")).toBe("a=1");
    expect(strip("forge_preview=x")).toBeUndefined();
    expect(strip("forge_preview")).toBeUndefined();
    expect(strip(undefined)).toBeUndefined();
    expect(strip("my_forge_preview=1; forge_preview2=2")).toBe("my_forge_preview=1; forge_preview2=2");
  });

  it("parses app cookies with whitespace and skips empty or malformed pairs", () => {
    const appCookie = createAppCookie({ baseUrl: "http://apps.localhost:3002", isFramed: false });
    expect(appCookie.read("forge_app =tok")).toBe("tok");
    expect(appCookie.read("forge_app; forge_app= ; forge_app=real")).toBe("real");
    expect(appCookie.readAll("forge_app=one; other=x; forge_app = two")).toEqual(["one", "two"]);
  });
});
