import { previewSlugSchema } from "@forge/shared";
import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

/**
 * Not renewed by use, so that somebody who is removed from a project loses its preview within
 * this time.
 */
const LIFETIME_S = 3600;

const ALGORITHM = "HS256";
/** Differs from the audience of tickets, which are signed with the same secret. */
const AUDIENCE = "forge-preview-cookie";

const NAME = "forge_preview";
/**
 * With this prefix browsers only accept the cookie from its own host, over https. Not every
 * browser makes an exception for localhost.
 */
const HOST_NAME = `__Host-${NAME}`;
const OURS = new Set([NAME, HOST_NAME]);

const claimsSchema = z.object({ slug: previewSlugSchema, exp: z.int() });

const nameOf = (pair: string) => (pair.split("=", 1)[0] ?? "").trim();
const pairsOf = (header: string) => header.split(";").map((pair) => pair.trim()).filter(Boolean);

export interface Cookies {
  /** A Set-Cookie header. */
  issue: (session: { slug: string; userId: string }, now?: Date) => Promise<string>;
  /** Until when a Cookie header opens this preview. Undefined if it does not. */
  verify: (header: string | undefined, slug: string) => Promise<Date | undefined>;
  /** A Cookie header without ours, for the app. */
  strip: (header: string | undefined) => string | undefined;
  /** The Set-Cookie headers of an app: none with our names, and none for other hosts. */
  confine: (headers: string[]) => string[];
}

export function createCookies({ secret, baseUrl }: { secret: string; baseUrl: string }): Cookies {
  const key = new TextEncoder().encode(secret);
  const name = new URL(baseUrl).protocol === "https:" ? HOST_NAME : NAME;

  return {
    async issue({ slug, userId }, now = new Date()) {
      const token = await new SignJWT({ slug })
        .setProtectedHeader({ alg: ALGORITHM })
        .setAudience(AUDIENCE)
        .setSubject(userId)
        .setExpirationTime(Math.floor(now.getTime() / 1000) + LIFETIME_S)
        .sign(key);
      return (
        `${name}=${token}; Path=/; Max-Age=${String(LIFETIME_S)}; ` +
        "HttpOnly; Secure; SameSite=None; Partitioned"
      );
    },

    async verify(header, slug) {
      // An app on another subdomain may have planted one of the same name, so try them all.
      for (const pair of pairsOf(header ?? "")) {
        if (nameOf(pair) !== name) continue;
        const token = pair.slice(pair.indexOf("=") + 1).trim();
        const payload = await jwtVerify(token, key, {
          algorithms: [ALGORITHM],
          audience: AUDIENCE,
        }).then((result) => result.payload, () => undefined);
        const claims = claimsSchema.safeParse(payload);
        if (claims.success && claims.data.slug === slug) return new Date(claims.data.exp * 1000);
      }
      return undefined;
    },

    strip(header) {
      const rest = pairsOf(header ?? "").filter((pair) => !OURS.has(nameOf(pair)));
      return rest.length > 0 ? rest.join("; ") : undefined;
    },

    confine(headers) {
      return headers
        .filter((header) => !OURS.has(nameOf(header.split(";", 1)[0] ?? "")))
        .map((header) => {
          const [pair, ...attributes] = header.split(";");
          const kept = attributes.filter((attribute) => nameOf(attribute).toLowerCase() !== "domain");
          return [pair, ...kept].join(";");
        });
    },
  };
}
