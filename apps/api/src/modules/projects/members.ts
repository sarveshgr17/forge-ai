import {
  type AddMemberInput,
  DomainError,
  type ProjectMember,
  type ProjectRole,
} from "@forge/shared";
import type { Prisma } from "../../generated/prisma/client.ts";
import type { PrismaClient } from "../../lib/prisma.ts";
import { lockProject } from "./lock.ts";

type Tx = Prisma.TransactionClient;

/** Who is asking, and in which project. */
export interface Caller {
  projectId: string;
  userId: string;
}

const WITH_USER = { user: { select: { email: true, name: true } } } as const;

type MemberRow = Prisma.ProjectMemberGetPayload<{ include: typeof WITH_USER }>;

function toMember({ userId, role, user }: MemberRow): ProjectMember {
  return { userId, email: user.email, name: user.name, role };
}

/**
 * Runs an owner's change under the project lock. The role is checked again there: another
 * owner may have demoted the caller after the route let the request in.
 */
function asOwner<T>(
  prisma: PrismaClient,
  { projectId, userId }: Caller,
  change: (tx: Tx) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    const caller = await tx.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId } },
    });
    if (caller?.role !== "OWNER") {
      throw new DomainError("FORBIDDEN", "Your role in this project does not allow that");
    }
    return change(tx);
  });
}

/** Needs the project lock: without it, two owners could each count the other. */
async function requireAnotherOwner(tx: Tx, projectId: string, userId: string): Promise<void> {
  const others = await tx.projectMember.count({
    where: { projectId, role: "OWNER", userId: { not: userId } },
  });
  if (others === 0) throw new DomainError("LAST_OWNER", "A project needs at least one owner");
}

async function findMember(tx: Tx, projectId: string, userId: string) {
  const member = await tx.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
  });
  if (!member) throw new DomainError("NOT_FOUND", "Member not found");
  return member;
}

/** Needs the project lock. */
async function remove(tx: Tx, projectId: string, userId: string): Promise<void> {
  const member = await findMember(tx, projectId, userId);
  if (member.role === "OWNER") await requireAnotherOwner(tx, projectId, userId);
  await tx.projectMember.delete({ where: { projectId_userId: { projectId, userId } } });
}

export async function listMembers(
  prisma: PrismaClient,
  projectId: string,
): Promise<ProjectMember[]> {
  const rows = await prisma.projectMember.findMany({
    where: { projectId },
    include: WITH_USER,
    orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
  });
  return rows.map(toMember);
}

export function addMember(
  prisma: PrismaClient,
  caller: Caller,
  { email, role }: AddMemberInput,
): Promise<ProjectMember> {
  const { projectId } = caller;
  return asOwner(prisma, caller, async (tx) => {
    const user = await tx.user.findUnique({ where: { email }, select: { id: true } });
    if (!user) throw new DomainError("NOT_FOUND", "No account uses that email");
    const key = { projectId, userId: user.id };
    // The lock makes this check safe: members are only added while holding it.
    if (await tx.projectMember.findUnique({ where: { projectId_userId: key } })) {
      throw new DomainError("ALREADY_MEMBER", "That person is already a member");
    }
    return toMember(
      await tx.projectMember.create({ data: { ...key, role }, include: WITH_USER }),
    );
  });
}

export function changeRole(
  prisma: PrismaClient,
  caller: Caller,
  userId: string,
  role: ProjectRole,
): Promise<ProjectMember> {
  const { projectId } = caller;
  return asOwner(prisma, caller, async (tx) => {
    const member = await findMember(tx, projectId, userId);
    if (member.role === "OWNER" && role !== "OWNER") {
      await requireAnotherOwner(tx, projectId, userId);
    }
    return toMember(
      await tx.projectMember.update({
        where: { projectId_userId: { projectId, userId } },
        data: { role },
        include: WITH_USER,
      }),
    );
  });
}

export function removeMember(prisma: PrismaClient, caller: Caller, userId: string): Promise<void> {
  return asOwner(prisma, caller, (tx) => remove(tx, caller.projectId, userId));
}

/** Any member may leave, except the last owner. */
export async function leave(prisma: PrismaClient, { projectId, userId }: Caller): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    await remove(tx, projectId, userId);
  });
}
