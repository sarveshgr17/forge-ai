import { AppError, type Role } from "@forge/common";
import { and, eq, isNull } from "drizzle-orm";
import type { WorkspaceDb } from "./db/index.js";
import { projectMembers, projects } from "./db/schema.js";

const ROLE_RANK: Record<Role, number> = {
  VIEWER: 1,
  EDITOR: 2,
  OWNER: 3,
};

/**
 * Returns the caller's role in an active (non-deleted) project, or null if not a member / deleted.
 */
export async function getActiveProjectRole(
  db: WorkspaceDb,
  projectId: number,
  userId: number,
): Promise<Role | null> {
  const [row] = await db
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
        isNull(projects.deletedAt),
      ),
    )
    .limit(1);

  return row?.role ?? null;
}

/**
 * Enforces §8.4 authorization: non-members and soft-deleted projects return 404 PROJECT_NOT_FOUND;
 * insufficient role returns 403 FORBIDDEN.
 */
export async function requireRole(
  db: WorkspaceDb,
  projectId: number,
  userId: number,
  minRole: Role,
): Promise<Role> {
  const role = await getActiveProjectRole(db, projectId, userId);
  if (!role) {
    throw new AppError(404, "PROJECT_NOT_FOUND", `Project ${projectId} not found`);
  }
  if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
    throw new AppError(403, "FORBIDDEN", "Insufficient project permissions");
  }
  return role;
}
