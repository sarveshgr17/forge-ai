import { expect, it } from "vitest";
import { previewOrigin, previewTicketClaimsSchema } from "../src/index.ts";

const slug = "abcdefghijkl012345678901";
const id = "0193f0e0-7c00-7000-8000-000000000000";

it("a preview has an origin of its own", () => {
  expect(previewOrigin("https://preview.example", slug)).toBe(`https://${slug}.preview.example`);
  expect(previewOrigin("http://preview.localhost:3002", slug)).toBe(
    `http://${slug}.preview.localhost:3002`,
  );
});

it("a ticket names a slug, a user, itself and its end", () => {
  const claims = { slug, sub: id, jti: id, exp: 1 };
  expect(previewTicketClaimsSchema.parse(claims)).toEqual(claims);
  for (const key of ["slug", "sub", "jti", "exp"]) {
    expect(previewTicketClaimsSchema.safeParse({ ...claims, [key]: undefined }).success).toBe(false);
  }
  expect(previewTicketClaimsSchema.safeParse({ ...claims, slug: "UPPER" }).success).toBe(false);
});
