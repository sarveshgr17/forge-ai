import type { SandboxJob } from "@forge/shared";
import { type Deps, removeSandbox } from "./deploy.ts";

/**
 * Removes a sandbox whose time is up or whose session is over. Otherwise returns when to look
 * again. The API decides, so activity at the last moment cannot be missed.
 */
export function createReaper(deps: Deps) {
  return async (job: SandboxJob): Promise<Date | undefined> => {
    const result = await deps.api.expire(job.sessionId);
    if (!result.over) return new Date(result.expiresAt);
    await removeSandbox(deps, job);
    deps.log.info({ sessionId: job.sessionId }, "Removed a sandbox");
    return undefined;
  };
}
