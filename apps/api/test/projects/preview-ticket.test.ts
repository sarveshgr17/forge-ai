import { previewTicketClaimsSchema, previewTicketResponseSchema } from "@forge/shared";
import { jwtVerify } from "jose";
import { expect, it } from "vitest";
import { createSession, startWithProject } from "../deploy/helpers.ts";
import { type Actor, createActor, errorCode, PREVIEW_SECRET, setRole } from "../helpers.ts";

const mint = (actor: Actor, projectId: string) =>
  actor.send("POST", `/api/projects/${projectId}/preview-ticket`);

const secret = new TextEncoder().encode(PREVIEW_SECRET);

async function startWithPreview() {
  const api = await startWithProject();
  const { app, ada, project } = api;
  const row = { projectId: project.id, userId: ada.userId, status: "READY" } as const;
  return { ...api, session: await createSession(app, row) };
}

it("gives a VIEWER a signed ticket for the slug of the live sandbox, valid for 60 seconds", async () => {
  const { app, project, session } = await startWithPreview();
  const viewer = await createActor(app);
  await setRole(app, project.id, viewer, "VIEWER");

  const before = Math.floor(Date.now() / 1000);
  const response = await mint(viewer, project.id);
  expect(response.statusCode).toBe(200);
  expect(response.headers["cache-control"]).toBe("no-store");
  const { url, expiresAt } = previewTicketResponseSchema.parse(response.json());
  const { origin, pathname, searchParams } = new URL(url);
  expect(origin).toBe(`https://${session.slug}.preview.forge.test`);
  expect(pathname).toBe("/__forge/open");

  const { payload, protectedHeader } = await jwtVerify(searchParams.get("ticket") ?? "", secret, {
    audience: "forge-preview-ticket",
  });
  expect(protectedHeader.alg).toBe("HS256");
  const claims = previewTicketClaimsSchema.parse(payload);
  expect(claims).toMatchObject({ slug: session.slug, sub: viewer.userId });
  expect(claims.exp - before).toBeGreaterThanOrEqual(60);
  expect(claims.exp - before).toBeLessThanOrEqual(62);
  expect(Date.parse(expiresAt)).toBe(claims.exp * 1000);
});

it("every ticket is a new one", async () => {
  const { ada, project } = await startWithPreview();
  const urls = await Promise.all([1, 2, 3].map(async () => (await mint(ada, project.id)).body));
  expect(new Set(urls).size).toBe(3);
});

it("refuses an outsider and a signed-out request", async () => {
  const { app, project } = await startWithPreview();
  const outsider = await createActor(app);
  expect((await mint(outsider, project.id)).statusCode).toBe(404);
  const url = `/api/projects/${project.id}/preview-ticket`;
  expect((await app.inject({ method: "POST", url })).statusCode).toBe(401);
});

it("answers 404 unless a sandbox is ready", async () => {
  const { app, ada, project } = await startWithProject();
  const expectNone = async () => {
    const response = await mint(ada, project.id);
    expect(response.statusCode).toBe(404);
    expect(errorCode(response)).toBe("NOT_FOUND");
  };
  await expectNone();
  for (const status of ["EXPIRED", "STOPPED", "INSTALLING"] as const) {
    await createSession(app, { projectId: project.id, userId: ada.userId, status });
    await expectNone();
  }
});
