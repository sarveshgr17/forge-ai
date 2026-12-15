import {
  ErrorResponseSchema,
  FileContentResponseSchema,
  FilePathQuerySchema,
  FileTreeResponseSchema,
  ProjectIdParamsSchema,
  WriteFileBodySchema,
  WriteFileResponseSchema,
} from "@forge/common";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { requireRole } from "../authz.js";
import type { WorkspaceDb } from "../db/index.js";
import { projectFiles } from "../db/schema.js";
import { deleteFile, readFile, saveFile, type StorageDeps } from "../storage.js";
import { buildFileTree } from "../tree.js";

export function registerFileRoutes(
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
    "/projects/:id/files",
    {
      schema: {
        params: ProjectIdParamsSchema,
        response: {
          200: FileTreeResponseSchema,
          404: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      await requireRole(db, request.params.id, request.userId, "VIEWER");
      const rows = await db
        .select({ path: projectFiles.path })
        .from(projectFiles)
        .where(eq(projectFiles.projectId, request.params.id));

      return buildFileTree(rows.map((r) => r.path));
    },
  );

  typed.get(
    "/projects/:id/files/content",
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
      await requireRole(db, request.params.id, request.userId, "VIEWER");
      return readFile(storage, request.params.id, request.query.path);
    },
  );

  typed.put(
    "/projects/:id/files/content",
    {
      schema: {
        params: ProjectIdParamsSchema,
        body: WriteFileBodySchema,
        response: {
          200: WriteFileResponseSchema,
          400: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
          413: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      await requireRole(db, request.params.id, request.userId, "EDITOR");
      return saveFile(storage, {
        projectId: request.params.id,
        path: request.body.path,
        content: request.body.content,
        userId: request.userId,
        now: now(),
      });
    },
  );

  typed.delete(
    "/projects/:id/files/content",
    {
      schema: {
        params: ProjectIdParamsSchema,
        querystring: FilePathQuerySchema,
        response: {
          204: z.undefined(),
          400: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      await requireRole(db, request.params.id, request.userId, "EDITOR");
      await deleteFile(storage, request.params.id, request.query.path, now());
      return reply.status(204).send();
    },
  );
}
