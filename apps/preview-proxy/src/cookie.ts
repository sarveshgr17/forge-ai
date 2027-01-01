import { APP_SESSION_TTL_S, previewSlugSchema } from "@forge/shared";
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
/** Holds the session of somebody who signed in to a generated app. The app never sees it. */
const APP_NAME = "forge_app";
const OURS = new Set([NAME, HOST_NAME, APP_NAME, `__Host-${APP_NAME}`]);

const claimsSchema = z.object({ slug: previewSlugSchema, exp: z.int() });

const MAX_COOKIE_CANDIDATES = 16;

const nameOf = (pair: string) => (pair.split("=", 1)[0] ?? "").trim();
const valueOf = (pair: string): string | undefined => {
  const index = pair.indexOf("=");
  if (index === -1) return undefined;
  const value = pair.slice(index + 1).trim();
  return value === "" ? undefined : value;
};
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

/** The session of a person in an app. `isFramed` is for previews, which are in our page. */
export function createAppCookie({ baseUrl, isFramed }: { baseUrl: string; isFramed: boolean }) {
  const name = new URL(baseUrl).protocol === "https:" ? `__Host-${APP_NAME}` : APP_NAME;
  const scope = isFramed ? "SameSite=None; Partitioned" : "SameSite=Lax";
  const readAll = (header: string | undefined): string[] => {
    const values: string[] = [];
    for (const pair of pairsOf(header ?? "")) {
      if (nameOf(pair) !== name) continue;
      const value = valueOf(pair);
      if (value !== undefined) values.push(value);
      if (values.length >= MAX_COOKIE_CANDIDATES) break;
    }
    return values;
  };
  return {
    readAll,
    read: (header: string | undefined): string | undefined => readAll(header)[0],
    /** An empty token removes the cookie. */
    write: (token: string): string =>
      `${name}=${token}; Path=/; Max-Age=${String(token === "" ? 0 : APP_SESSION_TTL_S)}; HttpOnly; Secure; ${scope}`,
  };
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
      // An app on another subdomain may have planted one of the same name, so try them all (bounded).
      let tried = 0;
      for (const pair of pairsOf(header ?? "")) {
        if (nameOf(pair) !== name) continue;
        const token = valueOf(pair);
        if (token === undefined) continue;
        if (++tried > MAX_COOKIE_CANDIDATES) break;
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
