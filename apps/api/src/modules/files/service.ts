import {
  type DeleteFileInput,
  DomainError,
  type FileContent,
  type FileEntry,
  type MoveFileInput,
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

/**
 * Commits what `change` makes of the head's files. It runs before the transaction: a slow upload
 * must not hold the lock, and if it fails there is no snapshot pointing at a blob that does not
 * exist.
 */
async function commitChange(
  { prisma, redis }: { prisma: PrismaClient; redis: Redis },
  { projectId, userId }: { projectId: string; userId: string },
  baseSnapshotId: string,
  change: (files: FileEntry[]) => FileEntry[] | Promise<FileEntry[]>,
): Promise<Snapshot> {
  const head = await getHead(prisma, projectId);
  // Refuses most stale edits early. The commit checks again, under the lock.
  if (head.id !== baseSnapshotId) throw staleSnapshot();
  const files = await change(head.files);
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

type Caller = { projectId: string; userId: string };
type Services = Stores & { redis: Redis };

/** Commits one file, new or changed, as a new snapshot. */
export function saveFile(
  services: Services,
  caller: Caller,
  { path, content, baseSnapshotId }: SaveFileInput,
): Promise<Snapshot> {
  return commitChange(services, caller, baseSnapshotId, async (files) => {
    const { sha256, sizeBytes } = await services.blobs.put(content);
    return [...files.filter((file) => file.path !== path), { path, sha256, sizeBytes }];
  });
}

function requireFile(files: FileEntry[], path: string): FileEntry {
  const file = files.find((entry) => entry.path === path);
  if (!file) throw new DomainError("NOT_FOUND", "File not found");
  return file;
}

export function deleteFile(
  services: Services,
  caller: Caller,
  { path, baseSnapshotId }: DeleteFileInput,
): Promise<Snapshot> {
  return commitChange(services, caller, baseSnapshotId, (files) => {
    const file = requireFile(files, path);
    return files.filter((entry) => entry !== file);
  });
}

/** Renames a file, also into another folder. What imports it is not changed. */
export function moveFile(
  services: Services,
  caller: Caller,
  { path, newPath, baseSnapshotId }: MoveFileInput,
): Promise<Snapshot> {
  return commitChange(services, caller, baseSnapshotId, (files) => {
    const file = requireFile(files, path);
    if (files.some((entry) => entry.path === newPath)) {
      throw new DomainError("VALIDATION_FAILED", "There is already a file with this path");
    }
    return files.map((entry) => (entry === file ? { ...file, path: newPath } : entry));
  });
}
