import { randomUUID } from "node:crypto";
import { DomainError, type FileEntry } from "@forge/shared";
import { describe, expect, it } from "vitest";
import { commitSnapshot } from "../../src/modules/snapshots/commit.ts";
import { createActor, createProject, headOf, startApp } from "../helpers.ts";

async function start() {
  const app = await startApp();
  const ada = await createActor(app);
  const project = await createProject(ada);
  const { files } = await headOf(ada, project.id);
  const commit = (baseSnapshotId: string, changed: FileEntry[] = files) =>
    app.prisma.$transaction((tx) =>
      commitSnapshot(tx, {
        projectId: project.id,
        baseSnapshotId,
        source: "MANUAL",
        authorId: ada.userId,
        files: changed,
      }),
    );
  const versions = async () => {
    const rows = await app.prisma.projectSnapshot.findMany({
      where: { projectId: project.id },
      orderBy: { version: "asc" },
    });
    return rows.map((row) => row.version);
  };
  const head = async () => {
    const row = await app.prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    return row.headSnapshotId ?? "";
  };
  return { app, ada, project, files, commit, versions, head };
}

const isStale = (error: unknown) => error instanceof DomainError && error.code === "STALE_SNAPSHOT";

describe("commitSnapshot", () => {
  it("10 concurrent commits that retry when stale leave no duplicate or missing version", async () => {
    const { commit, versions, head } = await start();
    const commitUntilDone = async () => {
      for (;;) {
        try {
          return await commit(await head());
        } catch (error) {
          if (!isStale(error)) throw error;
        }
      }
    };
    await Promise.all(Array.from({ length: 10 }, commitUntilDone));
    expect(await versions()).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
  });

  it("10 concurrent commits on one base produce one winner, which becomes the head", async () => {
    const { project, commit, versions, head } = await start();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => commit(project.headSnapshotId)),
    );
    const winners = results.filter((result) => result.status === "fulfilled");
    const losers = results.filter((result) => result.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers.every((result) => isStale(result.reason))).toBe(true);
    expect(await versions()).toEqual([1, 2]);
    expect(await head()).toBe(winners[0]?.value.id);
  });

  it("rolls everything back when a file row is refused", async () => {
    const { project, files, commit, versions, head } = await start();
    const bad = { path: "a/../b", sha256: "0".repeat(64), sizeBytes: 0 };
    await expect(commit(project.headSnapshotId, [...files, bad])).rejects.toThrow();
    expect(await versions()).toEqual([1]);
    expect(await head()).toBe(project.headSnapshotId);
  });

  it("refuses a project that does not exist", async () => {
    const { app, ada, files } = await start();
    const commit = app.prisma.$transaction((tx) =>
      commitSnapshot(tx, {
        projectId: randomUUID(),
        baseSnapshotId: null,
        source: "SEED",
        authorId: ada.userId,
        files,
      }),
    );
    await expect(commit).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
