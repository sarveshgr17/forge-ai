import { DomainError } from "@forge/shared";
import type { Prisma } from "../../generated/prisma/client.ts";

/**
 * Locks a project until the transaction ends. Everything that depends on the project's head
 * or its set of owners takes this lock first, so those changes happen one at a time.
 *
 * FOR UPDATE and not the weaker FOR NO KEY UPDATE: the head is part of a unique key, so
 * moving it needs the stronger lock anyway, and upgrading midway could deadlock.
 */
export async function lockProject(
  tx: Prisma.TransactionClient,
  projectId: string,
): Promise<{ headSnapshotId: string | null }> {
  const [project] = await tx.$queryRaw<{ headSnapshotId: string | null }[]>`
    SELECT "headSnapshotId" FROM "Project" WHERE "id" = ${projectId}::uuid FOR UPDATE`;
  if (!project) throw new DomainError("NOT_FOUND", "Project not found");
  return project;
}
