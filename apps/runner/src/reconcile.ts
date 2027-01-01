import { type Deps, removeSandbox } from "./deploy.ts";

/**
 * Catches what the other jobs missed: sessions whose time is up, and sandboxes that no live
 * session owns, for example after a crash.
 */
export function createReconciler(deps: Deps) {
  return async (): Promise<void> => {
    const sandboxes = await deps.provider.list();
    const over = new Set(await deps.api.reconcile(sandboxes.map(({ sessionId }) => sessionId)));
    const orphans = sandboxes.filter(({ sessionId }) => over.has(sessionId));
    const results = await Promise.allSettled(sandboxes.map(async ({ sessionId, slug }) => {
      if (over.has(sessionId)) return removeSandbox(deps, { sessionId, slug });
      // One attempt per sweep until acknowledged or the session ends. A route by
      // itself says nothing about readiness during a restart (D100).
      for (const jobId of await deps.routes.pendingReady(sessionId)) {
        if ((await deps.routes.get(slug))?.sessionId !== sessionId) return;
        await deps.api.report(sessionId, { status: "READY", jobId });
        await deps.routes.clearReady(sessionId, jobId);
      }
    }));
    const errors = results
      .filter((result) => result.status === "rejected")
      .map((result): unknown => result.reason);
    if (orphans.length > 0) deps.log.warn({ count: orphans.length }, "Removed orphaned sandboxes");
    if (errors.length > 0) throw new AggregateError(errors, "Could not reconcile some sandboxes");
  };
}
