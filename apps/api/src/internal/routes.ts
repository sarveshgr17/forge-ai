import {
  checkResultSchema,
  DomainError,
  filePathSchema,
  MAX_SITE_BYTES,
  publishResultSchema,
  reconcileSchema,
  reportStatusSchema,
  reportSyncedSchema,
} from "@forge/shared";
import type { FastifyInstance } from "fastify";
import type { Checks } from "../modules/projects/checks.ts";
import type { Publications } from "../modules/projects/publications.ts";
import type { Sandboxes } from "../modules/projects/sandboxes.ts";
import { isId } from "../plugins/project-access.ts";

const SANDBOXES = "/internal/sandboxes";
const SANDBOX = `${SANDBOXES}/:sessionId`;
const CHECK = "/internal/checks/:checkId";

interface SandboxParams {
  Params: { sessionId: string };
}

function sessionIdOf({ sessionId }: SandboxParams["Params"]): string {
  if (!isId(sessionId)) throw new DomainError("NOT_FOUND", "Sandbox not found");
  return sessionId;
}

interface CheckParams {
  Params: { checkId: string };
}

function checkIdOf({ checkId }: CheckParams["Params"]): string {
  if (!isId(checkId)) throw new DomainError("NOT_FOUND", "Check not found");
  return checkId;
}

const PUBLICATION = "/internal/publications/:publicationId";
interface PublicationParams {
  Params: { publicationId: string };
}

function publicationIdOf({ publicationId }: PublicationParams["Params"]): string {
  if (!isId(publicationId)) throw new DomainError("NOT_FOUND", "Publication not found");
  return publicationId;
}

/**
 * `server.ts` has checked the caller: the runner, or the preview proxy where a route says so.
 * There is no user here.
 */
export function registerInternalRoutes(
  internal: FastifyInstance,
  { sandboxes, checks, publications }: { sandboxes: Sandboxes; checks: Checks; publications: Publications },
): void {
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
    // Checks and builds have sandboxes too, but no session.
    const over = await checks.without(await sandboxes.reconcile(sessionIds));
    return { over: await publications.without(over) };
  });

  internal.get<CheckParams>(`${CHECK}/files`, (request) => checks.files(checkIdOf(request.params)));

  internal.post<CheckParams>(`${CHECK}/result`, async (request, reply) => {
    await checks.report(checkIdOf(request.params), checkResultSchema.parse(request.body));
    return reply.code(204).send();
  });

  const parseAs = "buffer";
  internal.addContentTypeParser("application/octet-stream", { parseAs }, (_request, body, done) => { done(null, body); });

  internal.get<PublicationParams>(`${PUBLICATION}/files`, (request) =>
    publications.files(publicationIdOf(request.params)),
  );
  internal.post<PublicationParams & { Querystring: { path?: string } }>(
    `${PUBLICATION}/files`,
    { bodyLimit: MAX_SITE_BYTES },
    async (request, reply) => {
      const path = filePathSchema.parse(request.query.path);
      const content = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      await publications.addFile(publicationIdOf(request.params), path, content);
      return reply.code(204).send();
    },
  );
  internal.post<PublicationParams>(`${PUBLICATION}/result`, async (request, reply) => {
    await publications.finish(publicationIdOf(request.params), publishResultSchema.parse(request.body));
    return reply.code(204).send();
  });
}
