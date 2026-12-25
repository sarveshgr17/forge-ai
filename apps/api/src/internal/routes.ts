import {
  DomainError,
  reconcileSchema,
  reportStatusSchema,
  reportSyncedSchema,
} from "@forge/shared";
import type { FastifyInstance } from "fastify";
import type { Sandboxes } from "../modules/projects/sandboxes.ts";
import { isId } from "../plugins/project-access.ts";

const SANDBOXES = "/internal/sandboxes";
const SANDBOX = `${SANDBOXES}/:sessionId`;

interface SandboxParams {
  Params: { sessionId: string };
}

function sessionIdOf({ sessionId }: SandboxParams["Params"]): string {
  if (!isId(sessionId)) throw new DomainError("NOT_FOUND", "Sandbox not found");
  return sessionId;
}

/**
 * `server.ts` has checked the caller: the runner, or the preview proxy where a route says so.
 * There is no user here.
 */
export function registerInternalRoutes(internal: FastifyInstance, sandboxes: Sandboxes): void {
  internal.post<SandboxParams>(`${SANDBOX}/status`, (request) =>
    sandboxes.report(sessionIdOf(request.params), reportStatusSchema.parse(request.body)),
  );

  /** Everything, for a new sandbox. */
  internal.get<SandboxParams>(`${SANDBOX}/files`, (request) =>
    sandboxes.files(sessionIdOf(request.params)),
  );

  /** What a running sandbox lacks. */
  internal.get<SandboxParams>(`${SANDBOX}/changes`, (request) =>
    sandboxes.changes(sessionIdOf(request.params)),
  );

  internal.post<SandboxParams>(`${SANDBOX}/synced`, async (request, reply) => {
    const { snapshotId } = reportSyncedSchema.parse(request.body);
    await sandboxes.synced(sessionIdOf(request.params), snapshotId);
    return reply.code(204).send();
  });

  internal.post<SandboxParams>(`${SANDBOX}/expire`, (request) =>
    sandboxes.expire(sessionIdOf(request.params)),
  );

  internal.post<SandboxParams>(
    `${SANDBOX}/activity`,
    { config: { caller: "preview-proxy" } },
    async (request, reply) => {
      await sandboxes.touch(sessionIdOf(request.params));
      return reply.code(204).send();
    },
  );

  internal.post(`${SANDBOXES}/reconcile`, async (request) => {
    const { sessionIds } = reconcileSchema.parse(request.body);
    return { over: await sandboxes.reconcile(sessionIds) };
  });
}
