import { DomainError, listSnapshotsSchema, restoreSnapshotSchema } from "@forge/shared";
import type { FastifyInstance } from "fastify";
import { isId } from "../../plugins/project-access.ts";
import * as service from "./service.ts";

const SNAPSHOTS = "/api/projects/:projectId/snapshots";

const VIEWER = { config: { projectRole: "VIEWER" } } as const;
const EDITOR = { config: { projectRole: "EDITOR" } } as const;

interface SnapshotParams {
  Params: { snapshotId: string };
}

function snapshotIdOf({ snapshotId }: SnapshotParams["Params"]): string {
  if (!isId(snapshotId)) throw new DomainError("NOT_FOUND", "Snapshot not found");
  return snapshotId;
}

export function registerSnapshotRoutes(app: FastifyInstance): void {
  const { prisma } = app;

  app.get(SNAPSHOTS, VIEWER, (request) =>
    service.listSnapshots(prisma, request.projectId, listSnapshotsSchema.parse(request.query)),
  );

  app.get<SnapshotParams>(`${SNAPSHOTS}/:snapshotId`, VIEWER, (request) =>
    service.getSnapshot(prisma, request.projectId, snapshotIdOf(request.params)),
  );

  app.post<SnapshotParams>(`${SNAPSHOTS}/:snapshotId/restore`, EDITOR, async (request, reply) => {
    const { projectId, userId } = request;
    const snapshotId = snapshotIdOf(request.params);
    const { baseSnapshotId } = restoreSnapshotSchema.parse(request.body);
    const snapshot = await service.restoreSnapshot(
      app,
      { projectId, snapshotId },
      { userId, baseSnapshotId },
    );
    await app.sandboxes.push(projectId);
    reply.code(201);
    return snapshot;
  });
}
