import type { SyncJob } from "@forge/shared";
import type { Deps } from "./deploy.ts";

const DEPENDENCY_FILES = new Set(["package.json", "package-lock.json"]);

/** Sends a running sandbox everything that changed since the last time this succeeded. */
export function createSyncer({ api, provider }: Pick<Deps, "api" | "provider">) {
  return async ({ sessionId }: SyncJob): Promise<void> => {
    const download = await api.changes(sessionId);
    if (!download) return;
    const { snapshotId, changes } = download;
    if (changes.files.length + changes.deleted.length === 0) return;
    await provider.sync(sessionId, changes);
    if (changes.files.some(({ path }) => DEPENDENCY_FILES.has(path))) {
      await provider.install(sessionId);
    }
    await api.synced(sessionId, snapshotId);
  };
}
