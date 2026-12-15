import {
  AppError,
  CreateProjectBodySchema,
  ErrorResponseSchema,
  ProjectIdParamsSchema,
  ProjectListResponseSchema,
  ProjectSchema,
  UpdateProjectBodySchema,
  type Project,
} from "@forge/common";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AccountClient } from "../account-client.js";
import { requireRole } from "../authz.js";
import type { WorkspaceDb } from "../db/index.js";
import { projectFiles, projectMembers, projects } from "../db/schema.js";
import { loadTemplateFiles, saveFile, type StorageDeps } from "../storage.js";

function toProjectResponse(
  row: {
    id: number;
    name: string;
    ownerId: number;
    createdAt: Date;
    updatedAt: Date;
  },
  role: "OWNER" | "EDITOR" | "VIEWER",
): Project {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.ownerId,
    role,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function registerProjectRoutes(
  app: FastifyInstance,
  deps: {
    db: WorkspaceDb;
    account: AccountClient;
    storage: StorageDeps;
    now: () => Date;
  },
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const { db, account, storage, now } = deps;

  typed.post(
    "/projects",
    {
      schema: {
        body: CreateProjectBodySchema,
        response: {
          201: ProjectSchema,
          400: ErrorResponseSchema,
          403: ErrorResponseSchema,
          502: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const plan = await account.getPlan(request.userId, request.requestId);
      const timestamp = now();

      const created = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${request.userId})`);

        const [owned] = await tx
          .select({ value: count() })
          .from(projects)
          .where(and(eq(projects.ownerId, request.userId), isNull(projects.deletedAt)));

        if ((owned?.value ?? 0) >= plan.maxProjects) {
          throw new AppError(
            403,
            "PROJECT_LIMIT_REACHED",
            `Plan limit of ${plan.maxProjects} projects reached`,
          );
        }

        const [project] = await tx
          .insert(projects)
          .values({
            name: request.body.name,
            ownerId: request.userId,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning();

        if (!project) {
          throw new AppError(500, "INTERNAL", "Failed to create project");
        }

        await tx.insert(projectMembers).values({
          projectId: project.id,
          userId: request.userId,
          role: "OWNER",
          createdAt: timestamp,
        });

        return project;
      });

      const templateFiles = loadTemplateFiles();
      try {
        for (const file of templateFiles) {
          await saveFile(storage, {
            projectId: created.id,
            path: file.path,
            content: file.content,
            userId: request.userId,
            now: timestamp,
          });
        }
      } catch (err) {
        request.log.error({ err, projectId: created.id }, "Template upload failed; cleaning up project");
        await db.transaction(async (tx) => {
          await tx.delete(projectFiles).where(eq(projectFiles.projectId, created.id));
          await tx.delete(projectMembers).where(eq(projectMembers.projectId, created.id));
          await tx.delete(projects).where(eq(projects.id, created.id));
        });
        throw new AppError(502, "UPSTREAM_UNAVAILABLE", "Failed to initialize project files");
      }

      return reply.status(201).send(toProjectResponse(created, "OWNER"));
    },
  );

  typed.get(
    "/projects",
    {
      schema: {
        response: {
          200: ProjectListResponseSchema,
        },
      },
    },
    async (request) => {
      const rows = await db
        .select({
          id: projects.id,
          name: projects.name,
          ownerId: projects.ownerId,
          role: projectMembers.role,
          createdAt: projects.createdAt,
          updatedAt: projects.updatedAt,
        })
        .from(projects)
        .innerJoin(projectMembers, eq(projectMembers.projectId, projects.id))
        .where(and(eq(projectMembers.userId, request.userId), isNull(projects.deletedAt)))
        .orderBy(desc(projects.updatedAt), desc(projects.id));

      return rows.map((row) => toProjectResponse(row, row.role));
    },
  );

  typed.get(
    "/projects/:id",
    {
      schema: {
        params: ProjectIdParamsSchema,
        response: {
          200: ProjectSchema,
          404: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const role = await requireRole(db, request.params.id, request.userId, "VIEWER");
      const [project] = await db
        .select()
        .from(projects)
        .where(and(eq(projects.id, request.params.id), isNull(projects.deletedAt)))
        .limit(1);

      if (!project) {
        throw new AppError(404, "PROJECT_NOT_FOUND", `Project ${request.params.id} not found`);
      }

      return toProjectResponse(project, role);
    },
  );

  typed.patch(
    "/projects/:id",
    {
      schema: {
        params: ProjectIdParamsSchema,
        body: UpdateProjectBodySchema,
        response: {
          200: ProjectSchema,
          400: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const role = await requireRole(db, request.params.id, request.userId, "EDITOR");
      const [updated] = await db
        .update(projects)
        .set({
          name: request.body.name,
          updatedAt: now(),
        })
        .where(and(eq(projects.id, request.params.id), isNull(projects.deletedAt)))
        .returning();

      if (!updated) {
        throw new AppError(404, "PROJECT_NOT_FOUND", `Project ${request.params.id} not found`);
      }

      return toProjectResponse(updated, role);
    },
  );

  typed.delete(
    "/projects/:id",
    {
      schema: {
        params: ProjectIdParamsSchema,
        response: {
          204: z.undefined(),
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      await requireRole(db, request.params.id, request.userId, "OWNER");
      const timestamp = now();
      await db
        .update(projects)
        .set({
          deletedAt: timestamp,
          updatedAt: timestamp,
        })
        .where(and(eq(projects.id, request.params.id), isNull(projects.deletedAt)));

      return reply.status(204).send();
    },
  );
}
