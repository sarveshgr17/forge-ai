import { type Snapshot, snapshotSchema, type SnapshotSource } from "@forge/shared";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { type LucideIcon, PencilLine, RotateCcw, Sparkles, Sprout } from "lucide-react";
import { useState } from "react";
import { useApi } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { LoadError, Loading, Notice } from "../../components/ui/Notice.tsx";
import { hasCode, messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";
import { useMembers } from "../members/MembersDialog.tsx";
import { useRefreshHead } from "./queries.ts";
import { VersionChanges } from "./VersionChanges.tsx";

const PAGE = 50;
const SOURCES: Record<SnapshotSource, string> = {
  SEED: "Starter template",
  AI: "AI",
  MANUAL: "Edit",
  RESTORE: "Restored",
};
const ICONS: Record<SnapshotSource, LucideIcon> = { SEED: Sprout, AI: Sparkles, MANUAL: PencilLine, RESTORE: RotateCcw };
const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function SourceIcon({ source }: { source: SnapshotSource }) {
  const Icon = ICONS[source];
  return <Icon className="size-4" />;
}

function restoreError(error: Error): string {
  if (hasCode(error, "STALE_SNAPSHOT")) {
    return "The project was changed in the meantime, so nothing was restored. The list is up to date now.";
  }
  if (hasCode(error, "GENERATION_IN_PROGRESS")) {
    return "The AI is changing this project. Restore again when it is done.";
  }
  return messageOf(error);
}

export function SnapshotHistory({
  projectId,
  headId,
  canRestore,
  onClose,
}: {
  projectId: string;
  headId: string;
  canRestore: boolean;
  onClose: () => void;
}) {
  const api = useApi();
  const [compared, setCompared] = useState<Snapshot>();
  const members = useMembers(projectId);
  const refreshHead = useRefreshHead(projectId);
  const url = `/api/projects/${projectId}/snapshots`;
  const snapshots = useInfiniteQuery({
    queryKey: keys.snapshots(projectId),
    queryFn: ({ pageParam, signal }) => {
      const before = pageParam === undefined ? "" : `&before=${String(pageParam)}`;
      return api.json(`${url}?limit=${String(PAGE)}${before}`, snapshotSchema.array(), { signal });
    },
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => (page.length < PAGE ? undefined : page.at(-1)?.version),
  });
  const restore = useMutation({
    // Restoring adds a version, so it can be undone, and needs no question first.
    mutationFn: (snapshotId: string) =>
      api.json(`${url}/${snapshotId}/restore`, snapshotSchema, {
        method: "POST",
        body: { baseSnapshotId: headId },
      }),
    onSuccess: refreshHead,
    onError: async (error) => {
      if (hasCode(error, "STALE_SNAPSHOT")) await refreshHead();
    },
  });

  const all = snapshots.data?.pages.flat() ?? [];
  const describe = ({ source, restoredFromId, authorId, createdAt }: Snapshot) => {
    const from = all.find(({ id }) => id === restoredFromId);
    const author = members.data?.find(({ userId }) => userId === authorId)?.name;
    const what = from ? `Restored version ${String(from.version)}` : SOURCES[source];
    return [what, author, time.format(new Date(createdAt))].filter(Boolean).join(" · ");
  };

  return (
    <Dialog title="History" side="right" onClose={onClose}>
      {restore.error && <Notice tone="warn" className="mb-3">{restoreError(restore.error)}</Notice>}
      {snapshots.isPending && <Loading />}
      {snapshots.error && !snapshots.data && (
        <LoadError message={messageOf(snapshots.error)} onRetry={() => { void snapshots.refetch(); }} />
      )}
      <ol className="-mx-2 flex flex-col">
        {all.map((snapshot) => (
          <li key={snapshot.id} className="flex items-center gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-fg/[0.04]">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-fg/[0.06] text-fg-3">
              <SourceIcon source={snapshot.source} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-medium text-fg-heading">{`Version ${String(snapshot.version)}`}</p>
              <p className="mt-0.5 text-xs text-fg-3">{describe(snapshot)}</p>
            </div>
            <Button
              look="quiet"
              size="sm"
              aria-label={`Changes in version ${String(snapshot.version)}`}
              onClick={() => { setCompared(snapshot); }}
            >
              Changes
            </Button>
            {snapshot.id === headId ? (
              <span className="rounded-full bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent-fg">Current</span>
            ) : (
              canRestore && (
                <Button
                  size="sm"
                  aria-label={`Restore version ${String(snapshot.version)}`}
                  disabled={restore.isPending}
                  onClick={() => { restore.mutate(snapshot.id); }}
                >
                  Restore
                </Button>
              )
            )}
          </li>
        ))}
      </ol>
      {snapshots.hasNextPage && (
        <Button
          size="sm"
          className="mt-3"
          disabled={snapshots.isFetchingNextPage}
          onClick={() => { void snapshots.fetchNextPage(); }}
        >
          Load earlier versions
        </Button>
      )}
      {compared && (
        <VersionChanges projectId={projectId} snapshot={compared} headId={headId} onClose={() => { setCompared(undefined); }} />
      )}
    </Dialog>
  );
}
