import {
  DomainError,
  type FileContent,
  type ReadFileInput,
  type SaveFileInput,
  type Snapshot,
} from "@forge/shared";
import type { Redis } from "ioredis";
import type { PrismaClient } from "../../lib/prisma.ts";
import type { BlobStore } from "../../lib/s3.ts";
import { refuseDuringGeneration } from "../ai/lock.ts";
import { commitSnapshot, staleSnapshot } from "../snapshots/commit.ts";
import { getHead, getSnapshot } from "../snapshots/service.ts";

interface Stores {
  prisma: PrismaClient;
  blobs: BlobStore;
}

export async function readFile(
  { prisma, blobs }: Stores,
  projectId: string,
  { path, snapshotId }: ReadFileInput,
): Promise<FileContent> {
  const snapshot = await (snapshotId === undefined
    ? getHead(prisma, projectId)
    : getSnapshot(prisma, projectId, snapshotId));
  const file = snapshot.files.find((entry) => entry.path === path);
  if (!file) throw new DomainError("NOT_FOUND", "File not found");
  const content = await blobs.get(file.sha256);
  return { ...file, snapshotId: snapshot.id, content: content.toString("utf8") };
}

/** Commits one file, new or changed, as a new snapshot. */
export async function saveFile(
  { prisma, blobs, redis }: Stores & { redis: Redis },
  { projectId, userId }: { projectId: string; userId: string },
  { path, content, baseSnapshotId }: SaveFileInput,
): Promise<Snapshot> {
  const head = await getHead(prisma, projectId);
  // Refuses most stale edits before uploading. The commit checks again, under the lock.
  if (head.id !== baseSnapshotId) throw staleSnapshot();

  // Before the transaction: a slow upload must not hold the lock, and if it fails there is
  // no snapshot pointing at a blob that does not exist.
  const { sha256, sizeBytes } = await blobs.put(content);
  const files = head.files.filter((file) => file.path !== path);
  files.push({ path, sha256, sizeBytes });
  return prisma.$transaction(async (tx) => {
    await refuseDuringGeneration(tx, redis, projectId);
    return commitSnapshot(tx, {
      projectId,
      baseSnapshotId,
      source: "MANUAL",
      authorId: userId,
      files,
    });
  });
}
