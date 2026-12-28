import { strFromU8, unzipSync } from "fflate";
import { expect, it, vi } from "vitest";
import { archiveName } from "../../src/modules/files/archive.ts";
import { MAX_FILES, requireFits } from "../../src/modules/files/limits.ts";
import { MAX_PROJECTS } from "../../src/modules/projects/service.ts";
import { createActor, createProject, errorCode, headOf, startApp } from "../helpers.ts";

async function start() {
  const app = await startApp();
  const ada = await createActor(app);
  const project = await createProject(ada, "Café & Co!");
  const url = `/api/projects/${project.id}/files`;
  const paths = async () => (await headOf(ada, project.id)).files.map(({ path }) => path);
  return { app, ada, project, url, paths, baseSnapshotId: project.headSnapshotId };
}

it("deletes a file as a new version, and keeps it in the old one", async () => {
  const { app, ada, project, url, paths, baseSnapshotId } = await start();
  const push = vi.spyOn(app.sandboxes, "push");
  const response = await ada.send("DELETE", url, { path: "src/App.tsx", baseSnapshotId });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({ version: 2, source: "MANUAL" });
  expect(await paths()).not.toContain("src/App.tsx");
  expect(push).toHaveBeenCalledOnce();
  const old = await ada.send("GET", `/api/projects/${project.id}/snapshots/${baseSnapshotId}`);
  expect(old.body).toContain("src/App.tsx");
});

it("renames a file without changing its content", async () => {
  const { ada, project, url, paths, baseSnapshotId } = await start();
  const before = (await headOf(ada, project.id)).files.find(({ path }) => path === "src/App.tsx");
  const body = { path: "src/App.tsx", newPath: "src/pages/Home.tsx", baseSnapshotId };
  expect((await ada.send("POST", `${url}/move`, body)).statusCode).toBe(200);
  expect(await paths()).not.toContain("src/App.tsx");
  const after = (await headOf(ada, project.id)).files.find(({ path }) => path === "src/pages/Home.tsx");
  expect(after?.sha256).toBe(before?.sha256);
});

it("refuses to rename onto another file, into a file, or out of the project", async () => {
  const { ada, url, paths, baseSnapshotId } = await start();
  const before = await paths();
  for (const newPath of ["index.html", "index.html/a.tsx", "../a.tsx"]) {
    const response = await ada.send("POST", `${url}/move`, { path: "src/App.tsx", newPath, baseSnapshotId });
    expect(response.statusCode, newPath).toBe(400);
  }
  expect(await paths()).toEqual(before);
});

it("answers 404 for a file that is not there, and 409 for an old base", async () => {
  const { ada, url, baseSnapshotId } = await start();
  const remove = (path: string) => ada.send("DELETE", url, { path, baseSnapshotId });
  expect((await remove("nope.ts")).statusCode).toBe(404);
  expect((await remove("src/App.tsx")).statusCode).toBe(200);
  expect(errorCode(await remove("index.html"))).toBe("STALE_SNAPSHOT");
});

it("downloads the latest version as a ZIP file with every file", async () => {
  const { ada, project, url, baseSnapshotId } = await start();
  await ada.send("PUT", url, { path: "src/héllo.ts", content: "👋", baseSnapshotId });
  const response = await ada.send("GET", `/api/projects/${project.id}/download`);
  expect(response.statusCode).toBe(200);
  expect(response.headers["content-disposition"]).toBe('attachment; filename="cafe-co.zip"');
  const files = unzipSync(response.rawPayload);
  const { files: head } = await headOf(ada, project.id);
  expect(Object.keys(files).sort()).toEqual(head.map(({ path }) => `cafe-co/${path}`).sort());
  expect(strFromU8(files["cafe-co/src/héllo.ts"] ?? new Uint8Array())).toBe("👋");
});

it("names the archive after the project, whatever it is called", () => {
  expect(archiveName('../"; rm -rf /')).toBe("rm-rf");
  expect(archiveName("日本語")).toBe("app");
});

it("limits the number and size of files", () => {
  const files = (count: number, sizeBytes: number) =>
    Array.from({ length: count }, (_, i) => ({ path: String(i), sizeBytes }));
  const MB = 1024 * 1024;
  expect(() => { requireFits(files(MAX_FILES, 1)); }).not.toThrow();
  expect(() => { requireFits(files(MAX_FILES + 1, 1)); }).toThrow("files at most");
  expect(() => { requireFits(files(1, MB + 1)); }).toThrow("too large");
  expect(() => { requireFits(files(20, MB)); }).not.toThrow();
  expect(() => { requireFits(files(21, MB)); }).toThrow("20 MB");
});

it("lets a user own a limited number of projects", async () => {
  const { app, ada } = await start();
  const rows = await app.prisma.project.createManyAndReturn({
    data: Array.from({ length: MAX_PROJECTS - 2 }, () => ({ name: "x" })),
  });
  await app.prisma.projectMember.createMany({
    data: rows.map(({ id }) => ({ projectId: id, userId: ada.userId, role: "OWNER" as const })),
  });
  const create = () => ada.send("POST", "/api/projects", { name: "One more" });
  const statuses = (await Promise.all([create(), create()])).map(({ statusCode }) => statusCode);
  expect(statuses.sort()).toEqual([201, 409]);
  expect(errorCode(await create())).toBe("LIMIT_REACHED");
});
