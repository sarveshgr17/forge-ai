import {
  DomainError,
  type ListSnapshotsInput,
  type Snapshot,
  type SnapshotDetail,
} from "@forge/shared";
import type { Redis } from "ioredis";
import type { Prisma } from "../../generated/prisma/client.ts";
import type { PrismaClient } from "../../lib/prisma.ts";
import { refuseDuringGeneration } from "../ai/lock.ts";
import { commitSnapshot, toSnapshot } from "./commit.ts";

const WITH_FILES = {
  files: { select: { path: true, sha256: true, sizeBytes: true }, orderBy: { path: "asc" } },
} as const satisfies Prisma.ProjectSnapshotInclude;

/** Newest first. */
export async function listSnapshots(
  prisma: PrismaClient,
  projectId: string,
  { before, limit }: ListSnapshotsInput,
): Promise<Snapshot[]> {
  const rows = await prisma.projectSnapshot.findMany({
    where: { projectId, ...(before === undefined ? {} : { version: { lt: before } }) },
    orderBy: { version: "desc" },
    take: limit,
  });
  return rows.map(toSnapshot);
}

/** Looks the snapshot up within the project, so another project's ID is simply not found. */
export async function getSnapshot(
  prisma: PrismaClient,
  projectId: string,
  snapshotId: string,
): Promise<SnapshotDetail> {
  const row = await prisma.projectSnapshot.findUnique({
    where: { projectId_id: { projectId, id: snapshotId } },
    include: WITH_FILES,
  });
  if (!row) throw new DomainError("NOT_FOUND", "Snapshot not found");
  return { ...toSnapshot(row), files: row.files };
}

export async function getHead(prisma: PrismaClient, projectId: string): Promise<SnapshotDetail> {
  const row = await prisma.projectSnapshot.findFirst({
    where: { projectId, headOf: { id: projectId } },
    include: WITH_FILES,
  });
  if (!row) throw new DomainError("NOT_FOUND", "Project not found");
  return { ...toSnapshot(row), files: row.files };
}

/** Adds a new head with the target's files. History is never rewritten. */
export async function restoreSnapshot(
  { prisma, redis }: { prisma: PrismaClient; redis: Redis },
  target: { projectId: string; snapshotId: string },
  { userId, baseSnapshotId }: { userId: string; baseSnapshotId: string },
): Promise<Snapshot> {
  const { projectId, snapshotId } = target;
  // Safe to read before the transaction, because snapshots never change.
  const { id: restoredFromId, files } = await getSnapshot(prisma, projectId, snapshotId);
  return prisma.$transaction(async (tx) => {
    await refuseDuringGeneration(tx, redis, projectId);
    return commitSnapshot(tx, {
      projectId,
      baseSnapshotId,
      source: "RESTORE",
      authorId: userId,
      restoredFromId,
      files,
    });
  });
}
