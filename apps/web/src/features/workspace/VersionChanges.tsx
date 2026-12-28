import { type FileEntry, fileContentSchema, type Snapshot, snapshotDetailSchema } from "@forge/shared";
import { useQuery } from "@tanstack/react-query";
import { structuredPatch } from "diff";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { useApi } from "../../app/services.ts";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { LoadError, Loading } from "../../components/ui/Notice.tsx";
import { cn } from "../../lib/cn.ts";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";

type Kind = "added" | "changed" | "deleted";
export interface FileChange {
  path: string;
  kind: Kind;
  before: string | undefined;
  after: string | undefined;
}

/** Which files differ, by their hashes. */
export function changesBetween(before: readonly FileEntry[], after: readonly FileEntry[]): FileChange[] {
  const old = new Map(before.map(({ path, sha256 }) => [path, sha256]));
  const now = new Map(after.map(({ path, sha256 }) => [path, sha256]));
  return [...new Set([...old.keys(), ...now.keys()])].sort().flatMap((path) => {
    const [from, to] = [old.get(path), now.get(path)];
    if (from === to) return [];
    const kind = from === undefined ? "added" : to === undefined ? "deleted" : "changed";
    return [{ path, kind, before: from, after: to }];
  });
}

/** Snapshots never change, so one that was loaded is never out of date. */
function useSnapshot(projectId: string, id: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: keys.snapshot(projectId, id ?? ""),
    queryFn: ({ signal }) => api.json(`/api/projects/${projectId}/snapshots/${id ?? ""}`, snapshotDetailSchema, { signal }),
    enabled: id !== null,
    staleTime: Infinity,
  });
}

function useText(projectId: string, path: string, sha256: string | undefined, snapshotId: string | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: keys.content(projectId, path, sha256 ?? ""),
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({ path, snapshotId: snapshotId ?? "" });
      return api.json(`/api/projects/${projectId}/files/content?${query.toString()}`, fileContentSchema, { signal });
    },
    enabled: sha256 !== undefined && snapshotId !== undefined,
    staleTime: Infinity,
  });
}

/** A longer comparison would freeze the page. */
const MAX_COMPARED = 200_000;
const LINES: Record<string, string> = { "+": "bg-success/10 text-fg", "-": "bg-danger/10 text-fg", " ": "text-fg-3" };

function Lines({ projectId, change, from, to }: {
  projectId: string;
  change: FileChange;
  from: string | undefined;
  to: string;
}) {
  const before = useText(projectId, change.path, change.before, from);
  const after = useText(projectId, change.path, change.after, to);
  const error = before.error ?? after.error;
  if (error) {
    return <LoadError message={messageOf(error)} onRetry={() => { void Promise.all([before.refetch(), after.refetch()]); }} />;
  }
  if ((change.before !== undefined && !before.data) || (change.after !== undefined && !after.data)) return <Loading />;
  const [old, now] = [before.data?.content ?? "", after.data?.content ?? ""];
  if (old.length + now.length > MAX_COMPARED) {
    return <p className="p-3 text-xs text-fg-3">This file is too large to compare here.</p>;
  }
  const { hunks } = structuredPatch(change.path, change.path, old, now, "", "", { context: 3 });
  return (
    <div className="overflow-x-auto font-mono text-xs leading-5">
      {hunks.length === 0 && <p className="p-3 text-fg-3">The file is empty.</p>}
      {hunks.map((hunk, index) => (
        <div key={hunk.newStart} className={cn("w-max min-w-full", index > 0 && "border-t border-line")}>
          {hunk.lines.map((line, number) => (
            <pre key={number} className={cn("px-3", LINES[line[0] ?? ""] ?? "text-fg-4 italic")}>{line}</pre>
          ))}
        </div>
      ))}
    </div>
  );
}

const KINDS: Record<Kind, { label: string; look: string }> = {
  added: { label: "New", look: "text-success" },
  changed: { label: "Changed", look: "text-warning-fg" },
  deleted: { label: "Deleted", look: "text-danger-fg" },
};

function Change({ change, startsOpen, ...rest }: {
  projectId: string;
  change: FileChange;
  from: string | undefined;
  to: string;
  startsOpen: boolean;
}) {
  const [isOpen, setIsOpen] = useState(startsOpen);
  const { label, look } = KINDS[change.kind];
  return (
    <li className="overflow-hidden rounded-xl border border-line">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => { setIsOpen(!isOpen); }}
        className="flex w-full items-center gap-2 px-3 py-2 text-left outline-none transition-colors hover:bg-fg/[0.04] focus-visible:ring-2 focus-visible:ring-accent/50"
      >
        <ChevronRight className={cn("size-3.5 shrink-0 text-fg-4 transition-transform", isOpen && "rotate-90")} />
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={change.path}>{change.path}</span>
        <span className={cn("text-xs font-medium", look)}>{label}</span>
      </button>
      {isOpen && <div className="max-h-96 overflow-y-auto border-t border-line"><Lines change={change} {...rest} /></div>}
    </li>
  );
}

const BASES = { previous: "What it changed", current: "What restoring would change" };
type Base = keyof typeof BASES;

/** What a version changed, and what the project would lose or get back by restoring it. */
export function VersionChanges({ projectId, snapshot, headId, startWith = "current", path, onClose }: {
  projectId: string;
  snapshot: Snapshot;
  headId: string;
  /** The comparison to show first. The head has only one. */
  startWith?: Base;
  /** A file that is open from the start. */
  path?: string;
  onClose: () => void;
}) {
  const isHead = snapshot.id === headId;
  const [base, setBase] = useState<Base>(isHead ? "previous" : startWith);
  const fromId = base === "current" ? headId : snapshot.parentId;
  const from = useSnapshot(projectId, fromId);
  const to = useSnapshot(projectId, snapshot.id);
  const error = from.error ?? to.error;
  const isReady = to.data !== undefined && (fromId === null || from.data !== undefined);
  const changes = isReady ? changesBetween(from.data?.files ?? [], to.data.files) : [];
  return (
    <Dialog title={`Version ${String(snapshot.version)}`} className="max-w-3xl" onClose={onClose}>
      {!isHead && (
        <div role="group" aria-label="Compare" className="mb-4 flex w-fit rounded-full bg-fg/[0.06] p-0.5">
          {(Object.keys(BASES) as Base[]).map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={base === one}
              onClick={() => { setBase(one); }}
              className="h-8 rounded-full px-3.5 text-fg-3 outline-none transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/50 aria-pressed:bg-surface aria-pressed:font-medium aria-pressed:text-fg-heading aria-pressed:shadow-surface"
            >
              {BASES[one]}
            </button>
          ))}
        </div>
      )}
      {error ? (
        <LoadError message={messageOf(error)} onRetry={() => { void Promise.all([from.refetch(), to.refetch()]); }} />
      ) : !isReady ? (
        <Loading />
      ) : changes.length === 0 ? (
        <p className="text-fg-3">The files are the same.</p>
      ) : (
        <ul aria-label="Changed files" className="flex max-h-[60svh] flex-col gap-2 overflow-y-auto">
          {changes.map((change) => (
            // The key closes them when the comparison changes.
            <Change key={`${base} ${change.path}`} projectId={projectId} change={change} from={fromId ?? undefined} to={snapshot.id} startsOpen={change.path === path} />
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/** What a snapshot changed, of which only the ID is known. */
export function SnapshotChanges({ projectId, snapshotId, headId, path, onClose }: {
  projectId: string;
  snapshotId: string;
  headId: string;
  path: string;
  onClose: () => void;
}) {
  const { data, error, refetch } = useSnapshot(projectId, snapshotId);
  if (data) {
    return <VersionChanges projectId={projectId} snapshot={data} headId={headId} startWith="previous" path={path} onClose={onClose} />;
  }
  return (
    <Dialog title="Changes" className="max-w-3xl" onClose={onClose}>
      {error ? <LoadError message={messageOf(error)} onRetry={() => { void refetch(); }} /> : <Loading />}
    </Dialog>
  );
}
