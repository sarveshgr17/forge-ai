import { isPublishing, type PublishState, publishEventSchema, publishStateSchema } from "@forge/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useApi } from "../../app/services.ts";
import { keys } from "../../lib/query-keys.ts";

/** Whether the app is public, and how publishing goes on, whoever has started it. */
export function usePublish(projectId: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  const queryKey = keys.publish(projectId);
  const url = `/api/projects/${projectId}/publish`;
  const { data, error, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.json(url, publishStateSchema, { signal }),
  });
  const isBusy = data !== undefined && isPublishing(data);

  useEffect(() => {
    if (!isBusy) return;
    const controller = new AbortController();
    const follow = async () => {
      const events = await api.stream(`${url}/stream`, publishEventSchema, { signal: controller.signal });
      for await (const { data: state } of events) queryClient.setQueryData(keys.publish(projectId), state);
    };
    follow().catch(() => undefined); // coming back to the window looks again
    return () => { controller.abort(); };
  }, [api, isBusy, projectId, queryClient, url]);

  const publish = useMutation({
    mutationFn: () => api.json(url, publishStateSchema, { method: "POST" }),
    onSuccess: (state) => { queryClient.setQueryData<PublishState>(queryKey, state); },
  });
  const unpublish = useMutation({
    mutationFn: () => api.request(url, { method: "DELETE" }),
    onSuccess: () => { queryClient.setQueryData<PublishState>(queryKey, { live: null, latest: null }); },
  });
  return { state: data, error, refetch, isBusy, publish, unpublish };
}

export type Publishing = ReturnType<typeof usePublish>;
