import { randomUUID } from "node:crypto";
import { type Snapshot, snapshotDetailSchema, snapshotSchema } from "@forge/shared";
import { describe, expect, it } from "vitest";
import { createActor, createProject, errorCode, headOf, startApp, uniqueContent } from "../helpers.ts";

async function start() {
  const app = await startApp();
  const ada = await createActor(app);
  const project = await createProject(ada);
  const url = `/api/projects/${project.id}`;
  const save = async (baseSnapshotId: string): Promise<Snapshot> => {
    const body = { path: "src/App.tsx", content: uniqueContent(), baseSnapshotId };
    return snapshotSchema.parse((await ada.send("PUT", `${url}/files`, body)).json());
  };
  const restore = (snapshotId: string, baseSnapshotId: string) =>
    ada.send("POST", `${url}/snapshots/${snapshotId}/restore`, { baseSnapshotId });
  const detail = async (id: string) =>
    snapshotDetailSchema.parse((await ada.send("GET", `${url}/snapshots/${id}`)).json());
  const list = async (query = "") =>
    snapshotSchema.array().parse((await ada.send("GET", `${url}/snapshots${query}`)).json());
  return { app, ada, project, url, save, restore, detail, list, v1: project.headSnapshotId };
}

describe("restore", () => {
  it("creates a new head with the target's blobs and leaves history intact", async () => {
    const { ada, project, save, restore, detail, list, v1 } = await start();
    const v2 = await save(v1);
    const before = [await detail(v1), await detail(v2.id)];

    const response = await restore(v1, v2.id);
    expect(response.statusCode).toBe(201);
    const v3 = snapshotSchema.parse(response.json());
    expect(v3).toMatchObject({
      version: 3,
      source: "RESTORE",
      parentId: v2.id,
      restoredFromId: v1,
      authorId: ada.userId,
    });

    const head = await headOf(ada, project.id);
    expect(head.id).toBe(v3.id);
    expect(head.files).toEqual(before[0]?.files);
    expect([await detail(v1), await detail(v2.id)]).toEqual(before);
    expect((await list()).map((snapshot) => snapshot.version)).toEqual([3, 2, 1]);
  });

  it("returns 409 when the head has moved, and creates nothing", async () => {
    const { save, restore, list, v1 } = await start();
    await save(v1);
    const response = await restore(v1, v1);
    expect(response.statusCode).toBe(409);
    expect(errorCode(response)).toBe("STALE_SNAPSHOT");
    expect(await list()).toHaveLength(2);
  });

  it("one of an edit and a restore at the same time wins", async () => {
    const { ada, url, restore, list, v1 } = await start();
    const responses = await Promise.all([
      restore(v1, v1),
      ada.send("PUT", `${url}/files`, { path: "a.ts", content: "x", baseSnapshotId: v1 }),
    ]);
    expect(responses.filter((response) => response.statusCode === 409)).toHaveLength(1);
    expect((await list()).map((snapshot) => snapshot.version)).toEqual([2, 1]);
  });
});

describe("another project's snapshot", () => {
  it("is 404 to read or restore, even for the owner of both projects", async () => {
    const { ada, url, restore, list, v1 } = await start();
    const other = await createProject(ada);
    for (const id of [other.headSnapshotId, randomUUID(), "not-a-uuid"]) {
      const read = await ada.send("GET", `${url}/snapshots/${id}`);
      expect(read.statusCode).toBe(404);
      const restored = await restore(id, v1);
      expect(restored.statusCode).toBe(404);
      expect(errorCode(restored)).toBe("NOT_FOUND");
    }
    // As the base it is only a head this project does not have.
    expect((await restore(v1, other.headSnapshotId)).statusCode).toBe(409);
    expect(await list()).toHaveLength(1);
    expect(await headOf(ada, other.id)).toMatchObject({ id: other.headSnapshotId, version: 1 });
  });
});

describe("GET /snapshots", () => {
  it("returns pages, newest first", async () => {
    const { ada, url, save, list, v1 } = await start();
    const v2 = await save(v1);
    await save(v2.id);
    expect((await list("?limit=2")).map((s) => s.version)).toEqual([3, 2]);
    expect((await list("?limit=2&before=2")).map((s) => s.version)).toEqual([1]);
    for (const query of ["?limit=0", "?limit=101", "?before=x"]) {
      expect((await ada.send("GET", `${url}/snapshots${query}`)).statusCode).toBe(400);
    }
  });
});
