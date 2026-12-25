import { type PreviewRoute, previewRouteKey, previewRouteSchema } from "@forge/shared";
import type { Redis } from "ioredis";

/** Where the preview proxy finds each sandbox. */
export interface Routes {
  /** The route also disappears by itself at `until`. */
  set: (slug: string, route: PreviewRoute, until: Date) => Promise<void>;
  get: (slug: string) => Promise<PreviewRoute | undefined>;
  delete: (slug: string) => Promise<void>;
}

export function createRoutes(redis: Redis): Routes {
  return {
    async set(slug, route, until) {
      await redis.set(previewRouteKey(slug), JSON.stringify(route), "PXAT", until.getTime());
    },
    async get(slug) {
      const route = await redis.get(previewRouteKey(slug));
      return route === null ? undefined : previewRouteSchema.parse(JSON.parse(route));
    },
    async delete(slug) {
      await redis.del(previewRouteKey(slug));
    },
  };
}

