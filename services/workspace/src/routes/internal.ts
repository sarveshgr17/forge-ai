import {
  AppError,
  ErrorResponseSchema,
  FileContentResponseSchema,
  FilePathQuerySchema,
  InternalProjectRoleResponseSchema,
  InternalProjectTreeResponseSchema,
  InternalRoleQuerySchema,
  InternalWriteFileBodySchema,
  ProjectIdParamsSchema,
  WriteFileResponseSchema,
} from "@forge/common";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { getActiveProjectRole } from "../authz.js";
import type { WorkspaceDb } from "../db/index.js";
import { projectFiles, projects } from "../db/schema.js";
import { readFile, saveFile, type StorageDeps } from "../storage.js";

async function assertActiveProject(db: WorkspaceDb, projectId: number): Promise<void> {
  const [row] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .limit(1);

  if (!row) {
    throw new AppError(404, "PROJECT_NOT_FOUND", `Project ${projectId} not found`);
  }
}

export function registerInternalRoutes(
  app: FastifyInstance,
  deps: {
    db: WorkspaceDb;
    storage: StorageDeps;
    now: () => Date;
  },
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const { db, storage, now } = deps;

  typed.get(
    "/internal/projects/:id/role",
    {
      schema: {
        params: ProjectIdParamsSchema,
        querystring: InternalRoleQuerySchema,
        response: {
          200: InternalProjectRoleResponseSchema,
        },
      },
    },
    async (request) => {
      const role = await getActiveProjectRole(db, request.params.id, request.query.userId);
      return { role };
    },
  );

  typed.get(
    "/internal/projects/:id/tree",
    {
      schema: {
        params: ProjectIdParamsSchema,
        response: {
          200: InternalProjectTreeResponseSchema,
          404: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      await assertActiveProject(db, request.params.id);
      const rows = await db
        .select({ path: projectFiles.path })
        .from(projectFiles)
        .where(eq(projectFiles.projectId, request.params.id))
        .orderBy(asc(projectFiles.path));

      return { paths: rows.map((r) => r.path) };
    },
  );

  typed.get(
    "/internal/projects/:id/file",
    {
      schema: {
        params: ProjectIdParamsSchema,
        querystring: FilePathQuerySchema,
        response: {
          200: FileContentResponseSchema,
          400: ErrorResponseSchema,
          404: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      await assertActiveProject(db, request.params.id);
      return readFile(storage, request.params.id, request.query.path);
    },
  );

  // Phase 3 shortcut: removed in Phase 4 (SAGA-7).
  typed.put(
    "/internal/projects/:id/file",
    {
      schema: {
        params: ProjectIdParamsSchema,
        body: InternalWriteFileBodySchema,
        response: {
          200: WriteFileResponseSchema,
          400: ErrorResponseSchema,
          404: ErrorResponseSchema,
          413: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      await assertActiveProject(db, request.params.id);
      return saveFile(storage, {
        projectId: request.params.id,
        path: request.body.path,
        content: request.body.content,
        userId: request.body.userId,
        now: now(),
      });
    },
  );
}
