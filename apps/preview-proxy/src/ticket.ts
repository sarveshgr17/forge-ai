import {
  PREVIEW_TICKET_JWT,
  type PreviewTicketClaims,
  previewTicketClaimsSchema,
} from "@forge/shared";
import type { Redis } from "ioredis";
import { jwtVerify } from "jose";

const usedKey = (jti: string) => `forge:preview-ticket:${jti}`;

/** Accepts a ticket from the API once. Throws if Redis cannot tell whether it was used. */
export function createTicketRedeemer({ redis, secret }: { redis: Redis; secret: string }) {
  const key = new TextEncoder().encode(secret);

  return async (ticket: string, slug: string): Promise<PreviewTicketClaims | undefined> => {
    const { algorithm, audience } = PREVIEW_TICKET_JWT;
    const payload = await jwtVerify(ticket, key, { algorithms: [algorithm], audience }).then(
      (result) => result.payload,
      () => undefined,
    );
    const claims = previewTicketClaimsSchema.safeParse(payload);
    if (!claims.success || claims.data.slug !== slug) return undefined;

    // A second longer than the ticket is valid, so that there is no moment in between.
    const { jti, exp } = claims.data;
    const isFirst = await redis.set(usedKey(jti), "", "PXAT", (exp + 1) * 1000, "NX");
    return isFirst === null ? undefined : claims.data;
  };
}
