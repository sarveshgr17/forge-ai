import {
  collectionNameSchema,
  dataQuerySchema,
  dataRecordsQuerySchema,
  DomainError,
} from "@forge/shared";
import type { FastifyInstance } from "fastify";
import { isId } from "../../plugins/project-access.ts";

const DATA = "/api/projects/:projectId/data";
const OWNER = { config: { projectRole: "OWNER" } } as const;

function requireId(id: string): string {
  if (!isId(id)) throw new DomainError("NOT_FOUND", "Not found");
  return id;
}

/** The Data tab. Only for owners, because it shows what other people have entered. */
export function registerDataRoutes(app: FastifyInstance): void {
  const { appData } = app;

  app.get(DATA, OWNER, (request) =>
    appData.overview(request.projectId, dataQuerySchema.parse(request.query).environment),
  );
  app.get(`${DATA}/records`, OWNER, (request) =>
    appData.records(request.projectId, dataRecordsQuerySchema.parse(request.query)),
  );
  app.get(`${DATA}/users`, OWNER, (request) =>
    appData.users(request.projectId, dataQuerySchema.parse(request.query).environment),
  );
  app.delete<{ Params: { recordId: string } }>(`${DATA}/records/:recordId`, OWNER, async (request, reply) => {
    await appData.deleteRecord(request.projectId, requireId(request.params.recordId));
    return reply.code(204).send();
  });
  app.delete<{ Params: { appUserId: string } }>(`${DATA}/users/:appUserId`, OWNER, async (request, reply) => {
    await appData.deleteUser(request.projectId, requireId(request.params.appUserId));
    return reply.code(204).send();
  });
  app.delete<{ Params: { collection: string } }>(`${DATA}/collections/:collection`, OWNER, async (request, reply) => {
    const { environment } = dataQuerySchema.parse(request.query);
    const collection = collectionNameSchema.parse(request.params.collection);
    await appData.clear(request.projectId, { environment, collection });
    return reply.code(204).send();
  });
}
