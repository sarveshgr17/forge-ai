import { filePathSchema, type SnapshotDetail } from "@forge/shared";
import { FilePlus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { Field } from "../../components/ui/Field.tsx";
import { Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { Editor } from "./Editor.tsx";
import { FileTree } from "./FileTree.tsx";
import type { Drafts } from "./useDrafts.ts";
import type { StagedFiles } from "./useGeneration.ts";
import { useSaveFile } from "./useSaveFile.ts";

function NewFileDialog({
  projectId,
  drafts,
  paths,
  onClose,
  onCreated,
}: {
  projectId: string;
  drafts: Drafts;
  paths: string[];
  onClose: () => void;
  onCreated: (path: string) => void;
}) {
  const save = useSaveFile(projectId, drafts);
  const [problem, setProblem] = useState<string>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input = new FormData(event.currentTarget).get("path");
    const path = filePathSchema.safeParse(typeof input === "string" ? input.trim() : "");
    if (!path.success) {
      setProblem(path.error.issues.find(({ code }) => code === "custom")?.message ?? "Enter a path");
      return;
    }
    if (paths.includes(path.data)) {
      setProblem("There is already a file with this path");
      return;
    }
    setProblem(undefined);
    save.mutate({ path: path.data, text: "" }, { onSuccess: () => { onCreated(path.data); } });
  };
  return (
    <Dialog title="New file" onClose={onClose}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <Field name="path" label="Path" placeholder="src/components/Header.tsx" autoComplete="off" error={problem} />
        {save.error && <Notice>{messageOf(save.error)}</Notice>}
        <div className="flex justify-end gap-2">
          <Button look="quiet" onClick={onClose}>Cancel</Button>
          <Button type="submit" look="primary" disabled={save.isPending}>Create</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function CodePanel({
  projectId,
  head,
  drafts,
  staged,
  canEdit,
  isGenerating,
  selected,
  onSelect,
}: {
  projectId: string;
  head: SnapshotDetail;
  drafts: Drafts;
  staged: StagedFiles;
  canEdit: boolean;
  isGenerating: boolean;
  selected: string;
  onSelect: (path: string) => void;
}) {
  const [isCreating, setIsCreating] = useState(false);

  const paths = new Set([...head.files.map(({ path }) => path), ...Object.keys(drafts.byPath)]);
  for (const [path, content] of Object.entries(staged)) {
    if (content === null) paths.delete(path);
    else paths.add(path);
  }
  const all = [...paths];
  const path = paths.has(selected) ? selected : all[0];
  const marks = new Map([
    ...Object.keys(drafts.byPath).map((one) => [one, "Edited"] as const),
    ...Object.keys(staged).map((one) => [one, "AI"] as const),
  ]);

  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-58 shrink-0 flex-col overflow-y-auto border-r border-line bg-canvas p-2 max-lg:w-40">
        <div className="mb-1 flex h-7 shrink-0 items-center justify-between pl-2 text-xs font-medium text-fg-3">
          Files
          {canEdit && (
            <Button
              look="quiet"
              size="icon-sm"
              aria-label="New file"
              disabled={isGenerating}
              onClick={() => { setIsCreating(true); }}
            >
              <FilePlus className="size-4" />
            </Button>
          )}
        </div>
        <FileTree paths={all} selected={path} marks={marks} onSelect={onSelect} />
      </div>
      <div className="min-w-0 flex-1">
        {path === undefined ? (
          <p className="p-6 text-fg-3">This project has no files.</p>
        ) : (
          <Editor
            projectId={projectId}
            head={head}
            path={path}
            drafts={drafts}
            staged={staged[path] ?? undefined}
            canEdit={canEdit}
            isGenerating={isGenerating}
            onMoved={onSelect}
          />
        )}
      </div>
      {isCreating && (
        <NewFileDialog
          projectId={projectId}
          drafts={drafts}
          paths={all}
          onClose={() => { setIsCreating(false); }}
          onCreated={(created) => {
            onSelect(created);
            setIsCreating(false);
          }}
        />
      )}
    </div>
  );
}
