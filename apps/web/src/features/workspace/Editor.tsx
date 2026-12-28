import type { SnapshotDetail } from "@forge/shared";
import { Copy } from "lucide-react";
import { type KeyboardEvent, lazy, Suspense } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { LoadError, Loading, Notice } from "../../components/ui/Notice.tsx";
import { Tip } from "../../components/ui/Tip.tsx";
import { cn } from "../../lib/cn.ts";
import { hasCode, messageOf } from "../../lib/http.ts";
import { copyText } from "../projects/link.ts";
import { FileActions } from "./FileActions.tsx";
import { FileIcon } from "./FileIcon.tsx";
import { useContent } from "./queries.ts";
import type { Drafts } from "./useDrafts.ts";
import { useSaveFile } from "./useSaveFile.ts";

// Monaco is large, and the other pages do not need it.
const CodeEditor = lazy(() => import("./CodeEditor.tsx"));

export function Editor({
  projectId,
  head,
  path,
  drafts,
  staged,
  canEdit,
  isGenerating,
  onMoved,
}: {
  projectId: string;
  head: SnapshotDetail;
  path: string;
  drafts: Drafts;
  /** What the running turn has written to this file. */
  staged: string | undefined;
  canEdit: boolean;
  isGenerating: boolean;
  onMoved: (path: string) => void;
}) {
  const sha256 = head.files.find((file) => file.path === path)?.sha256;
  const saved = useContent({ projectId, path, sha256, snapshotId: head.id });
  const save = useSaveFile(projectId, drafts);

  const draft = drafts.byPath[path];
  const text = staged ?? draft?.text ?? saved.data?.content;
  const isReadOnly = !canEdit || isGenerating;
  const error = save.variables?.path === path ? save.error : null;
  // While saving, the head can be ahead of the draft for a moment.
  const hasChanged = draft !== undefined && !save.isPending && draft.baseSha !== (sha256 ?? null);
  const isStale = !isGenerating && (hasChanged || (draft !== undefined && hasCode(error, "STALE_SNAPSHOT")));
  const canSave = draft !== undefined && !isReadOnly && !save.isPending && !isStale;

  const change = (next: string) => {
    if (isReadOnly || next === text) return;
    const isUnchanged = next === saved.data?.content && !hasChanged && !save.isPending;
    drafts.set(path, isUnchanged ? undefined : { text: next, baseSha: draft ? draft.baseSha : (sha256 ?? null) });
  };
  const submit = () => {
    if (draft) save.mutate({ path, text: draft.text });
  };
  const discard = () => {
    save.reset();
    drafts.set(path, undefined);
  };
  const overwrite = () => {
    if (!draft) return;
    drafts.set(path, { ...draft, baseSha: sha256 ?? null });
    submit();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
    event.preventDefault(); // the browser would save the page
    if (canSave) submit();
  };

  let notice = null;
  if (isStale) {
    notice = (
      <Notice
        tone="warn"
        actions={
          <>
            <Button size="sm" onClick={discard}>Load latest version</Button>
            <Button size="sm" onClick={overwrite}>Save my version</Button>
          </>
        }
      >
        {hasChanged
          ? "This file was changed after you started to edit it. Your text is still here, but it is not saved."
          : "The project was changed in the meantime, but not this file. Your text is still here, but it is not saved."}
      </Notice>
    );
  } else if (error && draft && !isGenerating) {
    notice = (
      <Notice tone="warn" actions={<Button size="sm" disabled={save.isPending} onClick={submit}>Try again</Button>}>
        {hasCode(error, "GENERATION_IN_PROGRESS")
          ? "The AI is changing this project, so nothing can be saved until it is done. Your text is still here."
          : messageOf(error)}
      </Notice>
    );
  }

  let body = <Loading />;
  if (text !== undefined) {
    body = (
      <Suspense fallback={<Loading label="Loading the editor" />}>
        <CodeEditor
          path={path}
          value={text}
          isReadOnly={isReadOnly}
          onChange={change}
        />
      </Suspense>
    );
  } else if (saved.error) {
    body = <LoadError message={messageOf(saved.error)} onRetry={() => { void saved.refetch(); }} />;
  }

  const status = isGenerating ? "Read-only while the AI works" : draft ? "Not saved" : `Version ${String(head.version)}`;
  return (
    <section aria-label="Editor" className="flex h-full flex-col bg-surface" onKeyDown={onKeyDown}>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3.5">
        <FileIcon path={path} />
        <h2 className="min-w-0 flex-1 truncate font-mono text-xs text-fg-2" title={path}>{path}</h2>
        <span
          className={cn(
            "truncate rounded-full px-2.5 py-0.5 text-xs font-medium",
            canEdit && (isGenerating || draft) ? "bg-warning/15 text-warning-fg" : "bg-fg/[0.06] text-fg-3",
          )}
        >
          {canEdit ? status : "Read-only"}
        </span>
        <Tip label="Copy code">
          <Button
            look="quiet"
            size="icon-sm"
            aria-label="Copy code"
            disabled={text === undefined}
            onClick={() => { void copyText(text ?? "", "Code copied"); }}
          >
            <Copy className="size-3.5" />
          </Button>
        </Tip>
        {canEdit && (
          <FileActions
            // The key closes its dialogs when another file is opened.
            key={path}
            projectId={projectId}
            path={path}
            hasDraft={draft !== undefined}
            isDisabled={isGenerating || sha256 === undefined}
            onMoved={onMoved}
            onDeleted={discard}
          />
        )}
        {canEdit && <Button look="primary" size="sm" className="h-7 px-3" disabled={!canSave} onClick={submit}>Save</Button>}
      </div>
      {notice && <div className="p-2">{notice}</div>}
      <div className="min-h-0 flex-1">{body}</div>
    </section>
  );
}
