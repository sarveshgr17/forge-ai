import { type Project, projectSchema } from "@forge/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../../app/services.ts";
import { keys } from "../../lib/query-keys.ts";

export function useProjects() {
  const api = useApi();
  return useQuery({
    queryKey: keys.projects,
    queryFn: ({ signal }) => api.json("/api/projects", projectSchema.array(), { signal }),
  });
}

/** Renames `project`, or creates one if there is none. */
export function useSaveProject(project?: Project) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string }) =>
      project
        ? api.json(`/api/projects/${project.id}`, projectSchema, { method: "PATCH", body })
        : api.json("/api/projects", projectSchema, { method: "POST", body }),
    onSuccess: async (saved) => {
      queryClient.setQueryData(keys.project(saved.id), saved);
      await queryClient.invalidateQueries({ queryKey: keys.projects });
    },
  });
}

const rankIn = (ids: readonly string[], { id }: Project) => (ids.includes(id) ? ids.indexOf(id) : Infinity);
/** `Infinity - Infinity` is not a number. */
const compareRanks = (a: number, b: number) => (a === b ? 0 : a - b);
/** ISO dates sort as text. */
export const byDate = (key: "updatedAt" | "createdAt") => (a: Project, b: Project) => b[key].localeCompare(a[key]);

export const byLastViewed = (projects: readonly Project[], viewed: readonly string[]): Project[] =>
  projects.toSorted((a, b) => compareRanks(rankIn(viewed, a), rankIn(viewed, b)) || byDate("updatedAt")(a, b));

export const byPin = (projects: readonly Project[], pinned: readonly string[]): Project[] =>
  projects.toSorted((a, b) => compareRanks(rankIn(pinned, a), rankIn(pinned, b)));
