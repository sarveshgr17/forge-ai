import { expect, it } from "vitest";
import { newSlug, originOf, signTicket, startProxy } from "./helpers.ts";

it("exchanges a ticket for a cookie, and sends the browser to the app without the ticket", async () => {
  const { open, slug, send, seen } = await startProxy();
  const answer = await open(await signTicket(slug));
  expect(answer.status).toBe(303);
  expect(answer.headers.location).toBe("/");
  expect(answer.headers["cache-control"]).toBe("no-store");
  expect(answer.headers["referrer-policy"]).toBe("no-referrer");
  expect(seen).toEqual([]);

  const cookie = answer.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
  expect(await send("/", { headers: { cookie } })).toMatchObject({ status: 200, body: "hello" });
});

it("a ticket works once", async () => {
  const { open, slug } = await startProxy();
  const ticket = await signTicket(slug);
  expect((await open(ticket)).status).toBe(303);
  const replay = await open(ticket);
  expect(replay.status).toBe(401);
  expect(replay.headers["set-cookie"]).toBeUndefined();
});

it("a ticket works once when it is used several times at the same moment", async () => {
  const { open, slug } = await startProxy();
  const ticket = await signTicket(slug);
  const answers = await Promise.all(Array.from({ length: 10 }, () => open(ticket)));
  expect(answers.filter(({ status }) => status === 303)).toHaveLength(1);
  expect(answers.filter(({ status }) => status === 401)).toHaveLength(9);
});

it("remembers a used ticket for as long as it would have been valid", async () => {
  const { open, slug, redis } = await startProxy();
  const ticket = await signTicket(slug);
  await open(ticket);
  const { jti } = JSON.parse(atob(ticket.split(".")[1] ?? "")) as { jti: string };
  const ttl = await redis.pttl(`forge:preview-ticket:${jti}`);
  expect(ttl).toBeGreaterThan(58_000);
  expect(ttl).toBeLessThanOrEqual(62_000);
});

it("refuses a ticket that is expired, changed, signed by someone else, or not a ticket", async () => {
  const { open, slug, send } = await startProxy();
  const good = await signTicket(slug);
  const [header = "", payload = "", signature = ""] = good.split(".");
  const claims = JSON.parse(atob(payload)) as object;
  const later = btoa(JSON.stringify({ ...claims, exp: 9_999_999_999 })).replace(/=+$/, "");
  const none = btoa(JSON.stringify({ alg: "none" })).replace(/=+$/, "");
  const bad = [
    await signTicket(slug, { expiresIn: 0 }),
    await signTicket(slug, { expiresIn: -1 }),
    await signTicket(slug, { secret: "x".repeat(40) }),
    await signTicket(slug, { audience: "forge-web" }),
    await signTicket(slug, { algorithm: "HS512", secret: "test-preview-secret-0123456789abcdef".padEnd(64, "x") }),
    `${header}.${later}.${signature}`,
    `${none}.${payload}.`,
    "nonsense",
    "",
  ];
  for (const ticket of bad) {
    const answer = await open(ticket);
    expect(answer.status, ticket).toBe(401);
    expect(answer.headers["set-cookie"]).toBeUndefined();
  }
  expect((await send("/__forge/open")).status).toBe(401);
  expect((await open(good)).status).toBe(303); // none of that used it up
});

it("refuses a ticket for another preview, and does not use it up", async () => {
  const { open, slug, addRoute } = await startProxy();
  const other = await addRoute();
  const ticket = await signTicket(other.slug);
  expect((await open(ticket)).status).toBe(401);
  const { host } = new URL(originOf(other.slug));
  expect((await open(ticket, { host })).status).toBe(303);
  expect((await open(await signTicket(slug), { host })).status).toBe(401);
});

it("answers 404 for a preview that does not exist, whatever the ticket", async () => {
  const { open } = await startProxy();
  const slug = newSlug();
  const answer = await open(await signTicket(slug), { host: new URL(originOf(slug)).host });
  expect(answer.status).toBe(404);
});

it("answers 503, not a cookie, when Redis cannot tell whether the ticket was used", async () => {
  const { open, slug, redis } = await startProxy();
  redis.disconnect();
  const answer = await open(await signTicket(slug));
  expect(answer.status).toBe(503);
  expect(answer.headers["set-cookie"]).toBeUndefined();
});
