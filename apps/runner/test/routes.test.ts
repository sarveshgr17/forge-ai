import { expect, it } from "vitest";
import { createWorld } from "./fakes.ts";
import { newSpec } from "./provider-contract.ts";

const OLD = "0199a000-0000-7000-8000-000000000001";
const NEW = "0199b000-0000-7000-8000-000000000001";
const until = () => new Date(Date.now() + 60_000);

it("removing an old sandbox leaves the address with the new one", async () => {
  const { routes } = createWorld();
  const { slug } = newSpec();
  await routes.set(slug, { sessionId: OLD, target: "http://old" }, until());
  await routes.set(slug, { sessionId: NEW, target: "http://new" }, until());
  await routes.delete(slug, OLD);
  expect(await routes.get(slug)).toEqual({ sessionId: NEW, target: "http://new" });
  await routes.delete(slug, NEW);
  expect(await routes.get(slug)).toBeUndefined();
});

it("an old deploy that finishes late does not take the address back", async () => {
  const { routes } = createWorld();
  const { slug } = newSpec();
  await routes.set(slug, { sessionId: NEW, target: "http://new" }, until());
  await routes.set(slug, { sessionId: OLD, target: "http://old" }, until());
  expect((await routes.get(slug))?.sessionId).toBe(NEW);
  await routes.delete(slug, NEW);
});
