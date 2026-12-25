import { createProjectSchema, type Project, projectSchema } from "@forge/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useApi } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { Field } from "../../components/ui/Field.tsx";
import { Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";

/** Renames `project`, or creates one if there is none. */
export function ProjectNameDialog({
  title,
  action,
  project,
  onClose,
  onDone,
}: {
  title: string;
  action: string;
  project?: Project;
  onClose: () => void;
  onDone: (project: Project) => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [isInvalid, setIsInvalid] = useState(false);
  const save = useMutation({
    mutationFn: (body: { name: string }) =>
      project
        ? api.json(`/api/projects/${project.id}`, projectSchema, { method: "PATCH", body })
        : api.json("/api/projects", projectSchema, { method: "POST", body }),
    onSuccess: async (saved) => {
      queryClient.setQueryData(keys.project(saved.id), saved);
      await queryClient.invalidateQueries({ queryKey: keys.projects });
      onDone(saved);
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input = createProjectSchema.safeParse(Object.fromEntries(new FormData(event.currentTarget)));
    setIsInvalid(!input.success);
    if (input.success) save.mutate(input.data);
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <Field
          name="name"
          label="Name"
          defaultValue={project?.name}
          autoComplete="off"
          error={isInvalid ? "Enter a name of up to 100 characters" : undefined}
        />
        {save.error && <Notice>{messageOf(save.error)}</Notice>}
        <div className="flex justify-end">
          <Button type="submit" look="primary" disabled={save.isPending}>{action}</Button>
        </div>
      </form>
    </Dialog>
  );
}
