import {
  type FileContent,
  fileContentSchema,
  projectSchema,
  type SnapshotDetail,
  snapshotDetailSchema,
} from "@forge/shared";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useApi } from "../../app/services.ts";
import { keys } from "../../lib/query-keys.ts";

export function useProject(projectId: string) {
  const api = useApi();
  return useQuery({
    queryKey: keys.project(projectId),
    queryFn: ({ signal }) => api.json(`/api/projects/${projectId}`, projectSchema, { signal }),
  });
}

/** The latest snapshot and its files. Its ID is the base of the next change. */
export function useHead(projectId: string) {
  const api = useApi();
  return useQuery({
    queryKey: keys.head(projectId),
    queryFn: ({ signal }) => api.json(`/api/projects/${projectId}/files`, snapshotDetailSchema, { signal }),
  });
}

export const headIn = (queryClient: QueryClient, projectId: string) =>
  queryClient.getQueryData<SnapshotDetail>(keys.head(projectId));

/** Loads the head and the history again, after something was committed or a base was stale. */
export function useRefreshHead(projectId: string) {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    await Promise.all(
      [keys.head(projectId), keys.snapshots(projectId)].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
  }, [queryClient, projectId]);
}

/** Without `sha256` there is no such file, and nothing is loaded. */
export function useContent({
  projectId,
  path,
  sha256,
  snapshotId,
}: {
  projectId: string;
  path: string;
  sha256: string | undefined;
  snapshotId: string;
}) {
  const api = useApi();
  return useQuery({
    queryKey: keys.content(projectId, path, sha256 ?? ""),
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({ path, snapshotId });
      const url = `/api/projects/${projectId}/files/content?${query.toString()}`;
      return api.json(url, fileContentSchema, { signal });
    },
    enabled: sha256 !== undefined,
    staleTime: Infinity, // the hash is in the key
  });
}

/** Saves loading what we know already: `content` is what `path` holds in the head. */
export function rememberContent(
  queryClient: QueryClient,
  { projectId, path, content }: { projectId: string; path: string; content: string },
): void {
  const head = headIn(queryClient, projectId);
  const entry = head?.files.find((file) => file.path === path);
  if (!head || !entry) return;
  const known: FileContent = { ...entry, snapshotId: head.id, content };
  queryClient.setQueryData(keys.content(projectId, path, entry.sha256), known);
}
