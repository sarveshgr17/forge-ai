import { type PreviewRoute, previewRouteKey, previewRouteSchema } from "@forge/shared";
import type { Redis } from "ioredis";

/** Where a sandbox is. The runner writes this, and it vanishes when the sandbox ends. */
export async function findRoute(redis: Redis, slug: string): Promise<PreviewRoute | undefined> {
  const route = await redis.get(previewRouteKey(slug));
  return route === null ? undefined : previewRouteSchema.parse(JSON.parse(route));
}
