import { randomUUID } from "node:crypto";
import {
  DomainError,
  PREVIEW_OPEN_PATH,
  PREVIEW_TICKET_JWT,
  PREVIEW_TICKET_TTL_S,
  previewOrigin,
  type PreviewTicketResponse,
} from "@forge/shared";
import type { FastifyInstance } from "fastify";
import { SignJWT } from "jose";

export interface PreviewConfig {
  /** Every preview is on a subdomain of this. */
  url: string;
  /** Shared with apps/preview-proxy. */
  secret: string;
}

/** Lets a member open the project's preview, which is on another domain and so sees no login. */
export function registerPreviewTicketRoute(
  app: FastifyInstance,
  { url: baseUrl, secret }: PreviewConfig,
): void {
  const key = new TextEncoder().encode(secret);

  app.post(
    "/api/projects/:projectId/preview-ticket",
    { config: { projectRole: "VIEWER" } },
    async ({ projectId, userId }, reply) => {
      const session = await app.prisma.sandboxSession.findFirst({
        where: { projectId, endedAt: null, status: "READY" },
        select: { slug: true },
      });
      if (!session) throw new DomainError("NOT_FOUND", "This project has no running preview");
      const { slug } = session;

      const expiresAt = Math.ceil(Date.now() / 1000) + PREVIEW_TICKET_TTL_S;
      const ticket = await new SignJWT({ slug })
        .setProtectedHeader({ alg: PREVIEW_TICKET_JWT.algorithm })
        .setAudience(PREVIEW_TICKET_JWT.audience)
        .setSubject(userId)
        .setJti(randomUUID())
        .setExpirationTime(expiresAt)
        .sign(key);
      const url = new URL(PREVIEW_OPEN_PATH, previewOrigin(baseUrl, slug));
      url.searchParams.set("ticket", ticket);

      reply.header("cache-control", "no-store");
      return {
        url: url.href,
        expiresAt: new Date(expiresAt * 1000).toISOString(),
      } satisfies PreviewTicketResponse;
    },
  );
}
