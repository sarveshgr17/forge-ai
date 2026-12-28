import { toast } from "sonner";
import { useApi } from "../../app/services.ts";
import { messageOf } from "../../lib/http.ts";

/** Saves the project's code as a ZIP file. A plain link could not say who is asking. */
export function useDownload(projectId: string): () => Promise<void> {
  const api = useApi();
  return async () => {
    try {
      const response = await api.request(`/api/projects/${projectId}/download`);
      const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1];
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = name ?? "app.zip";
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(messageOf(error));
    }
  };
}
