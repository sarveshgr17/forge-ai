import { type PreviewRoute, previewRouteKey, previewRouteSchema } from "@forge/shared";
import type { Redis } from "ioredis";

/** Where the preview proxy finds each sandbox. */
export interface Routes {
  /**
   * The route also disappears by itself at `until`. Does nothing if a newer session has the
   * address, because all previews of a project share one (D103).
   */
  set: (slug: string, route: PreviewRoute, until: Date) => Promise<void>;
  get: (slug: string) => Promise<PreviewRoute | undefined>;
  /** Only the route of this session. */
  delete: (slug: string, sessionId: string) => Promise<void>;
}

/** Session IDs are UUIDs of version 7, so the later one is greater. */
const SET = `
local old = redis.call("GET", KEYS[1])
if old and cjson.decode(old).sessionId > ARGV[1] then return 0 end
redis.call("SET", KEYS[1], ARGV[2], "PXAT", ARGV[3])
return 1`;

const DELETE = `
local old = redis.call("GET", KEYS[1])
if old and cjson.decode(old).sessionId == ARGV[1] then redis.call("DEL", KEYS[1]) end
return 1`;

export function createRoutes(redis: Redis): Routes {
  return {
    async set(slug, route, until) {
      const value = JSON.stringify(route);
      await redis.eval(SET, 1, previewRouteKey(slug), route.sessionId, value, until.getTime());
    },
    async get(slug) {
      const route = await redis.get(previewRouteKey(slug));
      return route === null ? undefined : previewRouteSchema.parse(JSON.parse(route));
    },
    async delete(slug, sessionId) {
      await redis.eval(DELETE, 1, previewRouteKey(slug), sessionId);
    },
  };
}

