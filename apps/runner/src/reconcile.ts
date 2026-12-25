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
    const results = await Promise.allSettled(orphans.map((orphan) => removeSandbox(deps, orphan)));
    const errors = results
      .filter((result) => result.status === "rejected")
      .map((result): unknown => result.reason);
    if (orphans.length > 0) deps.log.warn({ count: orphans.length }, "Removed orphaned sandboxes");
    if (errors.length > 0) throw new AggregateError(errors, "Could not remove some sandboxes");
  };
}
