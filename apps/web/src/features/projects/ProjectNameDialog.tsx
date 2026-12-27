import { createProjectSchema, type Project } from "@forge/shared";
import { type FormEvent, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { Field } from "../../components/ui/Field.tsx";
import { Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { useSaveProject } from "./queries.ts";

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
  const [isInvalid, setIsInvalid] = useState(false);
  const save = useSaveProject(project);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input = createProjectSchema.safeParse(Object.fromEntries(new FormData(event.currentTarget)));
    setIsInvalid(!input.success);
    if (input.success) save.mutate(input.data, { onSuccess: onDone });
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <Field
          name="name"
          label="Name"
          defaultValue={project?.name}
          autoComplete="off"
          onFocus={(event) => { event.currentTarget.select(); }}
          error={isInvalid ? "Enter a name of up to 100 characters" : undefined}
        />
        {save.error && <Notice>{messageOf(save.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button look="quiet" onClick={onClose}>Cancel</Button>
          <Button type="submit" look="primary" disabled={save.isPending}>{action}</Button>
        </div>
      </form>
    </Dialog>
  );
}
