import {
  AppError,
  ErrorResponseSchema,
  InviteMemberBodySchema,
  MemberParamsSchema,
  ProjectIdParamsSchema,
  ProjectMemberSchema,
  ProjectMembersResponseSchema,
  UpdateMemberRoleBodySchema,
} from "@forge/common";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AccountClient } from "../account-client.js";
import { requireRole } from "../authz.js";
import type { WorkspaceDb } from "../db/index.js";
import { projectMembers } from "../db/schema.js";

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: string; cause?: { code?: string } };
  return record.code === "23505" || record.cause?.code === "23505";
}

export function registerMemberRoutes(
  app: FastifyInstance,
  deps: {
    db: WorkspaceDb;
    account: AccountClient;
    now: () => Date;
  },
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const { db, account, now } = deps;

  typed.get(
    "/projects/:id/members",
    {
      schema: {
        params: ProjectIdParamsSchema,
        response: {
          200: ProjectMembersResponseSchema,
          404: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      await requireRole(db, request.params.id, request.userId, "VIEWER");

      const members = await db
        .select({
          userId: projectMembers.userId,
          role: projectMembers.role,
        })
        .from(projectMembers)
        .where(eq(projectMembers.projectId, request.params.id))
        .orderBy(asc(projectMembers.createdAt), asc(projectMembers.userId));

      const users = await account.getUsersByIds(
        members.map((m) => m.userId),
        request.requestId,
      );
      const userById = new Map(users.map((u) => [u.id, u]));

      return members.flatMap((member) => {
        const user = userById.get(member.userId);
        if (!user) return [];
        return [
          {
            userId: member.userId,
            name: user.name,
            email: user.email,
            role: member.role,
          },
        ];
      });
    },
  );

  typed.post(
    "/projects/:id/members",
    {
      schema: {
        params: ProjectIdParamsSchema,
        body: InviteMemberBodySchema,
        response: {
          201: ProjectMemberSchema,
          400: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
          409: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      await requireRole(db, request.params.id, request.userId, "OWNER");
      const user = await account.lookupByEmail(
        request.body.email.toLowerCase(),
        request.requestId,
      );

      try {
        await db.insert(projectMembers).values({
          projectId: request.params.id,
          userId: user.id,
          role: request.body.role,
          createdAt: now(),
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new AppError(409, "ALREADY_MEMBER", "User is already a member of this project");
        }
        throw err;
      }

      return reply.status(201).send({
        userId: user.id,
        name: user.name,
        email: user.email,
        role: request.body.role,
      });
    },
  );

  typed.patch(
    "/projects/:id/members/:userId",
    {
      schema: {
        params: MemberParamsSchema,
        body: UpdateMemberRoleBodySchema,
        response: {
          200: ProjectMemberSchema,
          400: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
          409: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      await requireRole(db, request.params.id, request.userId, "OWNER");

      const [existing] = await db
        .select({ role: projectMembers.role })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, request.params.id),
            eq(projectMembers.userId, request.params.userId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new AppError(404, "USER_NOT_FOUND", `Member ${request.params.userId} not found`);
      }
      if (existing.role === "OWNER") {
        throw new AppError(409, "CANNOT_CHANGE_OWNER", "Cannot change the role of the project OWNER");
      }

      await db
        .update(projectMembers)
        .set({ role: request.body.role })
        .where(
          and(
            eq(projectMembers.projectId, request.params.id),
            eq(projectMembers.userId, request.params.userId),
          ),
        );

      const [user] = await account.getUsersByIds([request.params.userId], request.requestId);
      if (!user) {
        throw new AppError(404, "USER_NOT_FOUND", `User ${request.params.userId} not found`);
      }

      return {
        userId: user.id,
        name: user.name,
        email: user.email,
        role: request.body.role,
      };
    },
  );

  typed.delete(
    "/projects/:id/members/:userId",
    {
      schema: {
        params: MemberParamsSchema,
        response: {
          204: z.undefined(),
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
          409: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      await requireRole(db, request.params.id, request.userId, "OWNER");

      const [existing] = await db
        .select({ role: projectMembers.role })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, request.params.id),
            eq(projectMembers.userId, request.params.userId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new AppError(404, "USER_NOT_FOUND", `Member ${request.params.userId} not found`);
      }
      if (existing.role === "OWNER") {
        throw new AppError(409, "CANNOT_CHANGE_OWNER", "Cannot remove the project OWNER");
      }

      await db
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, request.params.id),
            eq(projectMembers.userId, request.params.userId),
          ),
        );

      return reply.status(204).send();
    },
  );
}
