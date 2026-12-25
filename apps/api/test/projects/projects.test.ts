import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { filePathSchema, projectSchema } from "@forge/shared";
import { expect, it } from "vitest";
import {
  createActor,
  createProject,
  errorCode,
  headOf,
  setRole,
  startApp,
  storageDownConfig,
  uniqueContent,
} from "../helpers.ts";

const TEMPLATE = join(import.meta.dirname, "../../templates/starter");

const TEMPLATE_PATHS = [
  ".gitignore",
  "index.html",
  "package-lock.json",
  "package.json",
  "src/App.tsx",
  "src/index.css",
  "src/main.tsx",
  "src/vite-env.d.ts",
  "tsconfig.json",
  "vite.config.ts",
];

it("the starter template holds exactly its source files, all with valid paths", async () => {
  const entries = await readdir(TEMPLATE, { recursive: true, withFileTypes: true });
  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(TEMPLATE, join(entry.parentPath, entry.name)));
  expect(paths.sort()).toEqual(TEMPLATE_PATHS);
  for (const path of paths) expect(filePathSchema.parse(path)).toBe(path);
});

it("a new project belongs to its creator and starts at v1, the starter template", async () => {
  const app = await startApp();
  const ada = await createActor(app);
  const response = await ada.send("POST", "/api/projects", { name: "  My app " });
  expect(response.statusCode).toBe(201);
  const project = projectSchema.parse(response.json());
  expect(project).toMatchObject({ name: "My app", role: "OWNER" });

  const head = await headOf(ada, project.id);
  expect(head).toMatchObject({
    id: project.headSnapshotId,
    version: 1,
    source: "SEED",
    parentId: null,
    authorId: ada.userId,
  });
  expect(head.files.map((file) => file.path).sort()).toEqual(TEMPLATE_PATHS);

  const content = await ada.send("GET", `/api/projects/${project.id}/files/content?path=src/App.tsx`);
  expect(content.json()).toMatchObject({
    content: await readFile(join(TEMPLATE, "src/App.tsx"), "utf8"),
  });
});

it("creates nothing when object storage is down", async () => {
  const app = await startApp(undefined, storageDownConfig);
  const ada = await createActor(app);
  const response = await ada.send("POST", "/api/projects", { name: "Demo" });
  expect(response.statusCode).toBe(503);
  expect(errorCode(response)).toBe("SERVICE_UNAVAILABLE");
  expect(await app.prisma.projectMember.count({ where: { userId: ada.userId } })).toBe(0);
});

it.each([{}, { name: "  " }, { name: "a".repeat(101) }, { name: "a\u0000b" }])(
  "refuses to create %j",
  async (body) => {
    const app = await startApp();
    const ada = await createActor(app);
    const response = await ada.send("POST", "/api/projects", body);
    expect(response.statusCode).toBe(400);
    expect(errorCode(response)).toBe("VALIDATION_FAILED");
  },
);

it("lists only the caller's projects, each with the caller's role", async () => {
  const app = await startApp();
  const [ada, bob] = await Promise.all([createActor(app), createActor(app)]);
  const own = await createProject(ada, "Own");
  const shared = await createProject(bob, "Shared");
  await createProject(bob, "Private");
  await setRole(app, shared.id, ada, "VIEWER");
  const response = await ada.send("GET", "/api/projects");
  expect(response.json()).toEqual([{ ...shared, role: "VIEWER" }, own]);
});

it("renames a project", async () => {
  const app = await startApp();
  const ada = await createActor(app);
  const { id } = await createProject(ada);
  const response = await ada.send("PATCH", `/api/projects/${id}`, { name: "Renamed" });
  expect(projectSchema.parse(response.json())).toMatchObject({ id, name: "Renamed", role: "OWNER" });
  expect((await ada.send("GET", `/api/projects/${id}`)).json()).toMatchObject({ name: "Renamed" });
});

it("deleting a project removes its history and members, but not another project's", async () => {
  const app = await startApp();
  const ada = await createActor(app);
  const [doomed, kept] = [await createProject(ada), await createProject(ada)];
  const url = `/api/projects/${doomed.id}`;
  // A parent chain and a restore, which the composite foreign keys must let go of.
  const saved = await ada.send("PUT", `${url}/files`, {
    path: "a.ts",
    content: uniqueContent(),
    baseSnapshotId: doomed.headSnapshotId,
  });
  const { id: v2 } = saved.json<{ id: string }>();
  const restore = await ada.send("POST", `${url}/snapshots/${doomed.headSnapshotId}/restore`, {
    baseSnapshotId: v2,
  });
  expect(restore.statusCode).toBe(201);

  expect((await ada.send("DELETE", url)).statusCode).toBe(204);
  expect((await ada.send("GET", url)).statusCode).toBe(404);
  const where = { projectId: doomed.id };
  expect(await app.prisma.projectSnapshot.count({ where })).toBe(0);
  expect(await app.prisma.projectMember.count({ where })).toBe(0);
  expect(await app.prisma.snapshotFile.count({ where: { snapshotId: v2 } })).toBe(0);
  expect((await headOf(ada, kept.id)).files).toHaveLength(TEMPLATE_PATHS.length);
});

it("deleting twice at once succeeds once", async () => {
  const app = await startApp();
  const ada = await createActor(app);
  const { id } = await createProject(ada);
  const responses = await Promise.all([
    ada.send("DELETE", `/api/projects/${id}`),
    ada.send("DELETE", `/api/projects/${id}`),
  ]);
  expect(responses.map((r) => r.statusCode).sort()).toEqual([204, 404]);
  expect((await ada.send("DELETE", `/api/projects/${randomUUID()}`)).statusCode).toBe(404);
});
