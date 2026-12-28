import { deleteFileSchema, DomainError, moveFileSchema, readFileSchema, saveFileSchema } from "@forge/shared";
import type { FastifyInstance } from "fastify";
import { getHead } from "../snapshots/service.ts";
import { DOWNLOAD_RATE_LIMIT, SAVE_RATE_LIMIT } from "../../plugins/rate-limit.ts";
import { archiveName, createArchive } from "./archive.ts";
import * as service from "./service.ts";

const FILES = "/api/projects/:projectId/files";

const VIEWER = { config: { projectRole: "VIEWER" } } as const;
/** One count for each route. */
const EDITOR = { config: { projectRole: "EDITOR", rateLimit: SAVE_RATE_LIMIT } } as const;

/** Paths travel in the query or the body, because the path guard refuses encoded slashes. */
export function registerFileRoutes(app: FastifyInstance): void {
  /** The head snapshot with its file list. Its ID is the base for the next edit. */
  app.get(FILES, VIEWER, (request) => getHead(app.prisma, request.projectId));

  app.get(`${FILES}/content`, VIEWER, (request) =>
    service.readFile(app, request.projectId, readFileSchema.parse(request.query)),
  );

  app.put(FILES, EDITOR, async (request) => {
    const snapshot = await service.saveFile(app, request, saveFileSchema.parse(request.body));
    await app.sandboxes.push(request.projectId);
    return snapshot;
  });

  app.delete(FILES, EDITOR, async (request) => {
    const snapshot = await service.deleteFile(app, request, deleteFileSchema.parse(request.body));
    await app.sandboxes.push(request.projectId);
    return snapshot;
  });

  app.post(`${FILES}/move`, EDITOR, async (request) => {
    const snapshot = await service.moveFile(app, request, moveFileSchema.parse(request.body));
    await app.sandboxes.push(request.projectId);
    return snapshot;
  });

  /** The head as a ZIP file. */
  app.get(
    "/api/projects/:projectId/download",
    { config: { projectRole: "VIEWER", rateLimit: DOWNLOAD_RATE_LIMIT } },
    async ({ projectId }, reply) => {
      const project = await app.prisma.project.findUnique({ where: { id: projectId } });
      if (!project) throw new DomainError("NOT_FOUND", "Project not found");
      const { files } = await getHead(app.prisma, projectId);
      const name = archiveName(project.name);
      return reply
        .headers({
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${name}.zip"`,
          "cache-control": "no-store",
        })
        .send(await createArchive(app.blobs, files, name));
    },
  );
}
