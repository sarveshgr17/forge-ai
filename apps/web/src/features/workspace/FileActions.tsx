import { filePathSchema, snapshotSchema } from "@forge/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Pencil, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useApi } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Confirm, Dialog } from "../../components/ui/Dialog.tsx";
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from "../../components/ui/Dropdown.tsx";
import { Field } from "../../components/ui/Field.tsx";
import { Notice } from "../../components/ui/Notice.tsx";
import { hasCode, messageOf } from "../../lib/http.ts";
import { headIn, useRefreshHead } from "./queries.ts";

type Change = { type: "delete" } | { type: "move"; newPath: string };

/** Changes the list of files, on top of the head that we know. */
function useChangeFile(projectId: string, path: string) {
  const api = useApi();
  const queryClient = useQueryClient();
  const refreshHead = useRefreshHead(projectId);
  return useMutation({
    mutationFn: async (change: Change) => {
      const base = { path, baseSnapshotId: headIn(queryClient, projectId)?.id };
      const url = `/api/projects/${projectId}/files`;
      await (change.type === "delete"
        ? api.json(url, snapshotSchema, { method: "DELETE", body: base })
        : api.json(`${url}/move`, snapshotSchema, { method: "POST", body: { ...base, newPath: change.newPath } }));
      await refreshHead();
    },
    onError: async (error) => {
      if (hasCode(error, "STALE_SNAPSHOT")) await refreshHead();
    },
  });
}

/** Renames or deletes the open file. */
export function FileActions({ projectId, path, hasDraft, isDisabled, onMoved, onDeleted }: {
  projectId: string;
  path: string;
  /** Renaming would leave an unsaved edit behind. */
  hasDraft: boolean;
  isDisabled: boolean;
  onMoved: (path: string) => void;
  onDeleted: () => void;
}) {
  const [open, setOpen] = useState<"move" | "delete">();
  const [problem, setProblem] = useState<string>();
  const change = useChangeFile(projectId, path);
  const close = () => {
    setOpen(undefined);
    setProblem(undefined);
    change.reset();
  };
  const move = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input = new FormData(event.currentTarget).get("path");
    const newPath = filePathSchema.safeParse(typeof input === "string" ? input.trim() : "");
    if (!newPath.success) {
      setProblem(newPath.error.issues.find(({ code }) => code === "custom")?.message ?? "Enter a path");
      return;
    }
    if (newPath.data === path) {
      close();
      return;
    }
    setProblem(undefined);
    change.mutate({ type: "move", newPath: newPath.data }, {
      onSuccess: () => {
        close();
        onMoved(newPath.data);
      },
    });
  };
  const error = change.error ? messageOf(change.error) : undefined;
  return (
    <>
      <Dropdown>
        <DropdownTrigger asChild>
          <Button look="quiet" size="icon-sm" aria-label={`Actions for ${path}`} disabled={isDisabled}>
            <Ellipsis className="size-4" />
          </Button>
        </DropdownTrigger>
        <DropdownContent align="end" className="w-44">
          <DropdownItem disabled={hasDraft} onSelect={() => { setOpen("move"); }}>
            <Pencil className="size-4" />{hasDraft ? "Rename (save first)" : "Rename"}
          </DropdownItem>
          <DropdownItem isDanger onSelect={() => { setOpen("delete"); }}><Trash2 className="size-4" />Delete</DropdownItem>
        </DropdownContent>
      </Dropdown>
      {open === "move" && (
        <Dialog
          title="Rename file"
          description="Files that import this one are not changed. You can ask the AI to do that."
          onClose={close}
        >
          <form noValidate onSubmit={move} className="flex flex-col gap-4">
            <Field name="path" label="Path" defaultValue={path} autoComplete="off" error={problem} />
            {error !== undefined && <Notice>{error}</Notice>}
            <div className="flex justify-end gap-2">
              <Button look="quiet" onClick={close}>Cancel</Button>
              <Button type="submit" look="primary" disabled={change.isPending}>Rename</Button>
            </div>
          </form>
        </Dialog>
      )}
      {open === "delete" && (
        <Confirm
          title={`Delete ${path}?`}
          action="Delete file"
          error={error}
          isPending={change.isPending}
          onConfirm={() => { change.mutate({ type: "delete" }, { onSuccess: () => { close(); onDeleted(); } }); }}
          onClose={close}
        >
          The app may stop working if other files use it. You can bring it back by restoring an earlier version.
        </Confirm>
      )}
    </>
  );
}
