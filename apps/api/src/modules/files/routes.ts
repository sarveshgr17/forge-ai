import { readFileSchema, saveFileSchema } from "@forge/shared";
import type { FastifyInstance } from "fastify";
import { getHead } from "../snapshots/service.ts";
import * as service from "./service.ts";

const FILES = "/api/projects/:projectId/files";

const VIEWER = { config: { projectRole: "VIEWER" } } as const;
const EDITOR = { config: { projectRole: "EDITOR" } } as const;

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
}
