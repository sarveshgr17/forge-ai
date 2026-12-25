import { randomUUID } from "node:crypto";
import { type Snapshot, snapshotSchema } from "@forge/shared";
import { describe, expect, it } from "vitest";
import {
  createActor,
  createProject,
  errorCode,
  headOf,
  startApp,
  storageDownConfig,
  uniqueContent,
} from "../helpers.ts";

async function start() {
  const app = await startApp();
  const ada = await createActor(app);
  const project = await createProject(ada);
  const url = `/api/projects/${project.id}/files`;
  const save = (path: string, content: string, baseSnapshotId: string) =>
    ada.send("PUT", url, { path, content, baseSnapshotId });
  const read = (path: string, snapshotId?: string) =>
    ada.send(
      "GET",
      `${url}/content?${new URLSearchParams({ path, ...(snapshotId && { snapshotId }) }).toString()}`,
    );
  return { app, ada, project, url, save, read, v1: project.headSnapshotId };
}

describe("PUT /files", () => {
  it("commits the edit as a new head and leaves the other files and v1 alone", async () => {
    const { ada, project, save, read, v1 } = await start();
    const before = await headOf(ada, project.id);
    const content = `${uniqueContent()}export const greeting = "héllo 👋";\n`;
    const response = await save("src/App.tsx", content, v1);
    expect(response.statusCode).toBe(200);
    const snapshot: Snapshot = snapshotSchema.parse(response.json());
    expect(snapshot).toMatchObject({ version: 2, source: "MANUAL", parentId: v1, authorId: ada.userId });

    const after = await headOf(ada, project.id);
    expect(after.id).toBe(snapshot.id);
    const others = (files: typeof after.files) => files.filter((file) => file.path !== "src/App.tsx");
    expect(others(after.files)).toEqual(others(before.files));
    expect((await read("src/App.tsx")).json()).toEqual({
      snapshotId: snapshot.id,
      path: "src/App.tsx",
      sha256: after.files.find((file) => file.path === "src/App.tsx")?.sha256,
      sizeBytes: Buffer.byteLength(content),
      content,
    });
    expect((await read("src/App.tsx", v1)).json()).not.toMatchObject({ content });
  });

  it("adds a new file, including an empty one", async () => {
    const { ada, project, save, read, v1 } = await start();
    const count = (await headOf(ada, project.id)).files.length;
    const response = await save("src/[id]/page.tsx", "", v1);
    expect(response.statusCode).toBe(200);
    expect((await headOf(ada, project.id)).files).toHaveLength(count + 1);
    expect((await read("src/[id]/page.tsx")).json()).toMatchObject({ content: "", sizeBytes: 0 });
  });

  it("returns 409 for a stale base and keeps the newer edit", async () => {
    const { save, read, v1 } = await start();
    const winner = uniqueContent();
    expect((await save("a.ts", winner, v1)).statusCode).toBe(200);
    const stale = await save("a.ts", uniqueContent(), v1);
    expect(stale.statusCode).toBe(409);
    expect(errorCode(stale)).toBe("STALE_SNAPSHOT");
    expect((await read("a.ts")).json()).toMatchObject({ content: winner });
  });

  it("lets one of several edits on the same base win", async () => {
    const { ada, project, save, v1 } = await start();
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, i) => save(`file-${String(i)}.ts`, uniqueContent(), v1)),
    );
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    expect(await headOf(ada, project.id)).toMatchObject({ version: 2 });
  });

  it("needs a base", async () => {
    const { ada, url } = await start();
    const response = await ada.send("PUT", url, { path: "a.ts", content: "" });
    expect(response.statusCode).toBe(400);
  });

  it("treats a base from another project or from nowhere as stale, and changes nothing", async () => {
    const { ada, project, save, v1 } = await start();
    const other = await createProject(ada);
    for (const base of [other.headSnapshotId, randomUUID()]) {
      const response = await save("a.ts", uniqueContent(), base);
      expect(response.statusCode).toBe(409);
      expect(errorCode(response)).toBe("STALE_SNAPSHOT");
    }
    expect(await headOf(ada, project.id)).toMatchObject({ id: v1 });
    expect(await headOf(ada, other.id)).toMatchObject({ id: other.headSnapshotId });
  });

  it.each(["../a", "/etc/passwd", "a//b", "a\\b", "a\u0000", "%2e%2e/a", ""])(
    "refuses the path %j",
    async (path) => {
      const { save, v1 } = await start();
      const response = await save(path, "x", v1);
      expect(response.statusCode).toBe(400);
      expect(errorCode(response)).toBe("VALIDATION_FAILED");
    },
  );

  it.each(["src", "package.json/a.ts"])(
    "refuses %s, which would make one path both a file and a folder",
    async (path) => {
      const { ada, project, save, v1 } = await start();
      expect((await save(path, "x", v1)).statusCode).toBe(400);
      expect(await headOf(ada, project.id)).toMatchObject({ id: v1 });
    },
  );

  it("refuses text that UTF-8 cannot hold, instead of altering it", async () => {
    const { save, v1 } = await start();
    expect((await save("a.ts", "\ud800", v1)).statusCode).toBe(400);
  });
});

describe("GET /files/content", () => {
  it("returns 404 for an unknown path and for another project's snapshot", async () => {
    const { ada, read } = await start();
    const other = await createProject(ada);
    expect((await read("nope.ts")).statusCode).toBe(404);
    expect((await read("package.json", other.headSnapshotId)).statusCode).toBe(404);
    expect((await read("package.json", randomUUID())).statusCode).toBe(404);
  });

  it("returns 400 for an unsafe path or a malformed snapshot ID", async () => {
    const { read } = await start();
    expect((await read("../a")).statusCode).toBe(400);
    expect((await read("package.json", "nope")).statusCode).toBe(400);
  });

  it("returns 503 when object storage is down", async () => {
    const { project } = await start();
    const down = await startApp(undefined, storageDownConfig);
    const eve = await createActor(down);
    await down.prisma.projectMember.create({
      data: { projectId: project.id, userId: eve.userId, role: "EDITOR" },
    });
    const url = `/api/projects/${project.id}/files`;
    expect((await eve.send("GET", `${url}/content?path=package.json`)).statusCode).toBe(503);

    const save = await eve.send("PUT", url, {
      path: "a.ts",
      content: uniqueContent(),
      baseSnapshotId: project.headSnapshotId,
    });
    expect(save.statusCode).toBe(503);
    // The blob goes first, so its failure leaves no snapshot behind.
    expect(await down.prisma.projectSnapshot.count({ where: { projectId: project.id } })).toBe(1);
  });
});
