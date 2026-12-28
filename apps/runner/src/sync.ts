import type { SyncJob } from "@forge/shared";
import type { Deps } from "./deploy.ts";

const DEPENDENCY_FILES = new Set(["package.json", "package-lock.json"]);

/** Sends a sandbox what changed. Returns the snapshot that it then has, if it was behind. */
export async function catchUp(
  { api, provider }: Pick<Deps, "api" | "provider">,
  sessionId: string,
): Promise<string | undefined> {
  const download = await api.changes(sessionId);
  if (!download) return undefined;
  const { snapshotId, changes } = download;
  if (changes.files.length + changes.deleted.length === 0) return undefined;
  await provider.sync(sessionId, changes);
  if (changes.files.some(({ path }) => DEPENDENCY_FILES.has(path))) {
    await provider.install(sessionId);
  }
  return snapshotId;
}

/** Sends a running sandbox everything that changed since the last time this succeeded. */
export function createSyncer(deps: Pick<Deps, "api" | "provider">) {
  return async ({ sessionId }: SyncJob): Promise<void> => {
    const snapshotId = await catchUp(deps, sessionId);
    if (snapshotId !== undefined) await deps.api.synced(sessionId, snapshotId);
  };
}
