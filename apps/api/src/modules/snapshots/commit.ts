import { DomainError, type FileEntry, type Snapshot, type SnapshotSource } from "@forge/shared";
import type { Prisma, ProjectSnapshot } from "../../generated/prisma/client.ts";
import { requireFits } from "../files/limits.ts";
import { lockProject } from "../projects/lock.ts";

export interface NewSnapshot {
  projectId: string;
  /** The head this change was made against. `null` only for a project's first snapshot. */
  baseSnapshotId: string | null;
  source: SnapshotSource;
  authorId: string;
  /** Set exactly when `source` is RESTORE. */
  restoredFromId?: string;
  /** The complete tree, not a change to it. Its blobs must already be stored. */
  files: FileEntry[];
}

export function toSnapshot(row: ProjectSnapshot): Snapshot {
  const { id, projectId, version, source, parentId, restoredFromId, authorId, createdAt } = row;
  return {
    id,
    projectId,
    version,
    source,
    parentId,
    restoredFromId,
    authorId,
    createdAt: createdAt.toISOString(),
  };
}

export const staleSnapshot = () =>
  new DomainError("STALE_SNAPSHOT", "The project has changed since you loaded it");

/** A path cannot be both a file and a folder: such a tree could not be written to disk. */
function requireValidTree(files: FileEntry[]): void {
  const paths = new Set(files.map((file) => file.path));
  for (const path of paths) {
    for (let end = path.indexOf("/"); end !== -1; end = path.indexOf("/", end + 1)) {
      const folder = path.slice(0, end);
      if (paths.has(folder)) {
        throw new DomainError("VALIDATION_FAILED", `"${folder}" cannot be both a file and a folder`);
      }
    }
  }
}

/**
 * The only code that creates snapshots. Adds one on top of `baseSnapshotId` and makes it the
 * head, or throws STALE_SNAPSHOT if the head is no longer that one.
 *
 * Runs in the caller's transaction, so that a caller can save related rows with it.
 */
export async function commitSnapshot(
  tx: Prisma.TransactionClient,
  { projectId, baseSnapshotId, files, ...details }: NewSnapshot,
): Promise<Snapshot> {
  requireValidTree(files);
  requireFits(files);
  const { headSnapshotId } = await lockProject(tx, projectId);
  if (headSnapshotId !== baseSnapshotId) throw staleSnapshot();

  const parent =
    headSnapshotId === null
      ? null
      : await tx.projectSnapshot.findUniqueOrThrow({ where: { id: headSnapshotId } });
  const snapshot = await tx.projectSnapshot.create({
    data: {
      ...details,
      projectId,
      version: (parent?.version ?? 0) + 1,
      parentId: parent?.id ?? null,
    },
  });
  await tx.snapshotFile.createMany({
    data: files.map(({ path, sha256, sizeBytes }) => ({
      snapshotId: snapshot.id,
      path,
      sha256,
      sizeBytes,
    })),
  });

  // The lock already guarantees this matches. The condition keeps the head safe even if some
  // future code moves it without taking the lock.
  const { count } = await tx.project.updateMany({
    where: { id: projectId, headSnapshotId: baseSnapshotId },
    data: { headSnapshotId: snapshot.id },
  });
  if (count !== 1) throw staleSnapshot();
  return toSnapshot(snapshot);
}
