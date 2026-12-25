import { DomainError, snapshotSchema } from "@forge/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../../app/services.ts";
import { hasCode } from "../../lib/http.ts";
import { headIn, rememberContent, useRefreshHead } from "./queries.ts";
import type { Drafts } from "./useDrafts.ts";

/**
 * Saves one file on top of the head that we know. The caller checks that this head has the
 * version of the file that the edit started from; the server checks that it is still the head.
 */
export function useSaveFile(projectId: string, drafts: Drafts) {
  const api = useApi();
  const queryClient = useQueryClient();
  const refreshHead = useRefreshHead(projectId);
  return useMutation({
    mutationFn: async ({ path, text }: { path: string; text: string }) => {
      const base = headIn(queryClient, projectId);
      if (!base) throw new DomainError("STALE_SNAPSHOT", "The project is not loaded yet");
      const body = { path, content: text, baseSnapshotId: base.id };
      const url = `/api/projects/${projectId}/files`;
      const saved = await api.json(url, snapshotSchema, { method: "PUT", body });
      await refreshHead();
      const head = headIn(queryClient, projectId);
      // It could not be loaded. The draft stays, or the old text would seem to be back.
      if (!head || head.version < saved.version) return;
      if (head.id === saved.id) {
        rememberContent(queryClient, { projectId, path, content: text });
        drafts.settle(path, text, head.files.find((file) => file.path === path)?.sha256);
      } else {
        drafts.settle(path, text, undefined); // somebody has saved another version since
      }
    },
    onError: async (error) => {
      if (hasCode(error, "STALE_SNAPSHOT")) await refreshHead();
    },
  });
}
