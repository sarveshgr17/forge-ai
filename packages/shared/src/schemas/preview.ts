import { z } from "zod";
import { previewSlugSchema } from "./deploy.ts";

/** What `apps/api` and `apps/preview-proxy` agree on. */

/** Paths that start like this belong to the proxy, and never reach a sandbox. */
export const PREVIEW_RESERVED_PATH = "/__forge/";

/** Exchanges `?ticket=` for the preview cookie. */
export const PREVIEW_OPEN_PATH = "/__forge/open";

export const PREVIEW_TICKET_TTL_S = 60;

/** A ticket is a JWT, signed with a secret that only the API and the proxy have. */
export const PREVIEW_TICKET_JWT = { algorithm: "HS256", audience: "forge-preview-ticket" } as const;

export const previewTicketClaimsSchema = z.object({
  slug: previewSlugSchema,
  /** The user it was made for. */
  sub: z.uuid(),
  /** Each works once. */
  jti: z.uuid(),
  exp: z.int().positive(),
});
export type PreviewTicketClaims = z.infer<typeof previewTicketClaimsSchema>;

export const previewTicketResponseSchema = z.object({
  /** Opens the preview, once. Load it in the iframe before `expiresAt`. */
  url: z.url(),
  expiresAt: z.iso.datetime(),
});
export type PreviewTicketResponse = z.infer<typeof previewTicketResponseSchema>;

/**
 * The origin of one preview. `baseUrl` must be an origin too: `https://preview.example` becomes
 * `https://<slug>.preview.example`.
 */
export function previewOrigin(baseUrl: string, slug: string): string {
  return baseUrl.replace("://", `://${slug}.`);
}
