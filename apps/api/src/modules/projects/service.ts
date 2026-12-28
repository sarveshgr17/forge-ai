import {
  type CreateProjectInput,
  DomainError,
  type Project,
  type ProjectRole,
  type RenameProjectInput,
} from "@forge/shared";
import type { Project as ProjectRow } from "../../generated/prisma/client.ts";
import type { PrismaClient } from "../../lib/prisma.ts";
import type { BlobStore } from "../../lib/s3.ts";
import { lockUser, QUEUEING } from "../billing/quota.ts";
import { commitSnapshot } from "../snapshots/commit.ts";
import { lockProject } from "./lock.ts";
import type { Sandboxes } from "./sandboxes.ts";
import type { TemplateFile } from "./template.ts";

/** That a user owns (D101). Being a member of others' does not count. */
export const MAX_PROJECTS = 100;

function toProject(row: ProjectRow, role: ProjectRole): Project {
  const { id, name, headSnapshotId, createdAt, updatedAt } = row;
  if (headSnapshotId === null) throw new Error(`Project ${id} has no head snapshot`);
  return {
    id,
    name,
    role,
    headSnapshotId,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

export async function createProject(
  { prisma, blobs }: { prisma: PrismaClient; blobs: BlobStore },
  userId: string,
  { name }: CreateProjectInput,
  template: TemplateFile[],
): Promise<Project> {
  const files = await Promise.all(
    template.map(async ({ path, content }) => {
      const { sha256, sizeBytes } = await blobs.put(content);
      return { path, sha256, sizeBytes };
    }),
  );
  return prisma.$transaction(async (tx) => {
    await lockUser(tx, userId); // or two at once could both be the last
    const owned = await tx.projectMember.count({ where: { userId, role: "OWNER" } });
    if (owned >= MAX_PROJECTS) {
      throw new DomainError("LIMIT_REACHED", `You can own ${String(MAX_PROJECTS)} projects at most. Delete one first.`);
    }
    // Not `create`: `id` is also part of the relation to the head, and without a head Prisma
    // 7.10 then inserts a null `id` instead of its default.
    const [project] = await tx.project.createManyAndReturn({ data: [{ name }] });
    if (!project) throw new Error("The new project was not returned");
    const { id } = project;
    await tx.projectMember.create({ data: { projectId: id, userId, role: "OWNER" } });
    await commitSnapshot(tx, {
      projectId: id,
      baseSnapshotId: null,
      source: "SEED",
      authorId: userId,
      files,
    });
    return toProject(await tx.project.findUniqueOrThrow({ where: { id } }), "OWNER");
  }, QUEUEING);
}

/** The caller's projects, most recently changed first. */
export async function listProjects(prisma: PrismaClient, userId: string): Promise<Project[]> {
  const memberships = await prisma.projectMember.findMany({
    where: { userId },
    include: { project: true },
    orderBy: [{ project: { updatedAt: "desc" } }, { projectId: "desc" }],
  });
  return memberships.map(({ project, role }) => toProject(project, role));
}

export async function getProject(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
): Promise<Project> {
  const membership = await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
    include: { project: true },
  });
  if (!membership) throw new DomainError("NOT_FOUND", "Project not found");
  return toProject(membership.project, membership.role);
}

export async function renameProject(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
  { name }: RenameProjectInput,
): Promise<Project> {
  // Unlike `update`, this does not fail if the project was deleted in the meantime.
  await prisma.project.updateMany({ where: { id: projectId }, data: { name } });
  return getProject(prisma, projectId, userId);
}

/** Blobs stay in storage, because other projects may use the same ones. */
export async function deleteProject(
  { prisma, sandboxes }: { prisma: PrismaClient; sandboxes: Sandboxes },
  projectId: string,
): Promise<void> {
  const session = await prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId); // no deploy can start now
    const live = await tx.sandboxSession.findFirst({ where: { projectId, endedAt: null } });
    await tx.project.delete({ where: { id: projectId } });
    return live;
  });
  if (session) await sandboxes.remove(session);
}
