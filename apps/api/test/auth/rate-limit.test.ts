import { expect, it } from "vitest";
import { errorCode, post, randomIp, startApp } from "../helpers.ts";

it.each(["signup", "login", "logout"])("allows 10 %s requests a minute per IP", async (name) => {
  const app = await startApp();
  const url = `/api/auth/${name}`;
  const ip = randomIp();
  for (let i = 1; i <= 10; i++) {
    expect((await post(app, url, { ip, body: {} })).statusCode, `request ${String(i)}`).not.toBe(429);
  }
  const eleventh = await post(app, url, { ip, body: {} });
  expect(eleventh.statusCode).toBe(429);
  expect(errorCode(eleventh)).toBe("RATE_LIMITED");
  expect(Number(eleventh.headers["retry-after"])).toBeGreaterThan(0);
  expect((await post(app, url, { body: {} })).statusCode).not.toBe(429);
});

it("allows many more refreshes, because every page load is one", async () => {
  const app = await startApp();
  const ip = randomIp();
  const refresh = async () => (await post(app, "/api/auth/refresh", { ip, body: {} })).statusCode;
  const statuses: number[] = [];
  for (let i = 1; i <= 121; i++) statuses.push(await refresh());
  expect(statuses).toEqual([...Array<number>(120).fill(401), 429]);
});

it("counts in Redis, so API instances share the limit", async () => {
  const [first, second] = [await startApp(), await startApp()];
  const ip = randomIp();
  for (let i = 0; i < 10; i++) await post(first, "/api/auth/login", { ip, body: {} });
  expect((await post(second, "/api/auth/login", { ip, body: {} })).statusCode).toBe(429);
});

it("ignores X-Forwarded-For unless a proxy is trusted", async () => {
  const app = await startApp();
  const ip = randomIp();
  const send = () =>
    post(app, "/api/auth/login", { ip, body: {}, headers: { "x-forwarded-for": randomIp() } });
  for (let i = 0; i < 10; i++) await send();
  expect((await send()).statusCode).toBe(429);
});
