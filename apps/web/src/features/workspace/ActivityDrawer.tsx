import type { SnapshotDetail } from "@forge/shared";
import { Check, ChevronRight, LoaderCircle, Minus, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { cn } from "../../lib/cn.ts";
import { type Activity, hasEdits, type Row, type RowStatus, summaryOf } from "./activity.ts";
import { FileIcon } from "./FileIcon.tsx";
import type { Outcome, StagedFiles } from "./useGeneration.ts";
import { SnapshotChanges } from "./VersionChanges.tsx";

const ICONS: Record<RowStatus, ReactNode> = {
  running: <LoaderCircle className="size-3.5 motion-safe:animate-spin" />,
  done: <Check className="size-3.5 text-success" />,
  failed: <X className="size-3.5 text-danger-fg" />,
  cut: <Minus className="size-3.5" />,
};

const CHECKS: Record<Activity["checks"][number], { status: RowStatus; label: string }> = {
  started: { status: "running", label: "Building the app to check it…" },
  passed: { status: "done", label: "The app builds" },
  failed: { status: "failed", label: "The app did not build" },
  skipped: { status: "cut", label: "The app could not be checked" },
  cut: { status: "cut", label: "Did not finish checking the app" },
};

const TOGGLE =
  "flex min-w-0 items-center gap-1.5 rounded-full text-left outline-none transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/50";

const Chevron = ({ isOpen }: { isOpen: boolean }) => (
  <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", isOpen && "rotate-90")} />
);

/** What the AI is up to, in a line or two. Folds away once the turn is over. */
export function ThoughtSummary({ activity: { thought, plan }, isRunning = false, isThinking = false }: {
  activity: Activity;
  isRunning?: boolean;
  isThinking?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const id = useId();
  const text = "line-clamp-2 text-[13px] text-fg-3 wrap-anywhere";
  if (isRunning) {
    if (thought === undefined && !isThinking) return null;
    return <p className={cn(text, isThinking && "shimmer-text")}>{thought ?? "Thinking…"}</p>;
  }
  if (plan.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-[13px] text-fg-3">
      <button type="button" aria-expanded={isOpen} aria-controls={id} onClick={() => { setIsOpen(!isOpen); }} className={cn(TOGGLE, "w-fit")}>
        <Chevron isOpen={isOpen} />Thought
      </button>
      <p id={id} hidden={!isOpen} className={cn(text, "ml-5", !isOpen && "hidden")}>{plan[0]}</p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-1 font-medium text-fg-2">{title}</p>
      <ul aria-label={title} className="flex flex-col gap-1">{children}</ul>
    </div>
  );
}

function Line({ status, children }: { status: RowStatus; children: ReactNode }) {
  return (
    <li className="flex min-w-0 items-start gap-2">
      <span className="mt-px shrink-0">{ICONS[status]}</span>{children}
    </li>
  );
}

const LINK = "rounded outline-none transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/50";

function FileRow({ row: { path, label, status }, onOpen, onCompare }: {
  row: Row;
  onOpen?: ((path: string) => void) | undefined;
  onCompare?: ((path: string) => void) | undefined;
}) {
  if (path === undefined) return <Line status={status}><span>{label}</span></Line>;
  const name = <><FileIcon path={path} /><span className="truncate" title={path}>{path}</span></>;
  const look = "flex min-w-0 items-center gap-1.5 font-mono text-fg-2";
  return (
    <Line status={status}>
      <span className="shrink-0">{label}</span>{" "}
      {onOpen ? (
        <button type="button" aria-label={`Open ${path}`} onClick={() => { onOpen(path); }} className={cn(look, LINK, "hover:underline")}>{name}</button>
      ) : (
        <span className={look}>{name}</span>
      )}
      {onCompare && (
        <button type="button" aria-label={`Changes to ${path}`} onClick={() => { onCompare(path); }} className={cn(LINK, "ml-auto shrink-0 underline underline-offset-2")}>
          Changes
        </button>
      )}
    </Line>
  );
}

const DISCARDED = "File changes from this turn were discarded.";

/** How the turn ended, in full. */
function endingOf(activity: Activity, outcome: Outcome | undefined): { status: RowStatus; text: string } | undefined {
  const discarded = hasEdits(activity) ? ` ${DISCARDED}` : "";
  switch (outcome?.type) {
    case "committed":
      return {
        status: "done",
        text: outcome.version === undefined ? "Saved as a new version." : `Committed snapshot v${String(outcome.version)}`,
      };
    case "stopped": return { status: "failed", text: `Stopped.${discarded}` };
    case "failed": return { status: "failed", text: `This turn did not finish.${discarded}` };
    case "unchanged": return { status: "cut", text: "No files were changed." };
    default: return undefined; // unknown: the error says so
  }
}

/** Where the files of a turn can be looked at. */
export interface FileAccess {
  projectId: string;
  head: SnapshotDetail;
  staged: StagedFiles;
  onOpenFile: (path: string) => void;
}

/** What a turn did: one line, which opens to a list with each file once (D109). */
export function ActivityDrawer({ activity, outcome, cost: share, isEmpty, snapshotId = null, files }: {
  activity: Activity;
  /** Missing while the turn runs. */
  outcome?: Outcome | undefined;
  /** The part of the daily limit that it used, such as "8%". Missing if it is not known. */
  cost?: string | undefined;
  /** There is nothing else to see of this turn. */
  isEmpty: boolean;
  /** What the turn was saved as. */
  snapshotId?: string | null;
  files: FileAccess;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [compared, setCompared] = useState<string>();
  const id = useId();
  const { plan, inspected, edited, checks, current } = activity;
  const summary = current ?? summaryOf(activity, outcome);
  const cost = share !== undefined && <span className="whitespace-nowrap tabular-nums">{share} of daily limit</span>;
  if (summary === undefined) {
    const isSilent = isEmpty && outcome?.type === "unchanged";
    return (isSilent || cost) && <p className="flex gap-2 text-xs text-fg-3">{isSilent && <span>No reply.</span>}{cost}</p>;
  }
  const ending = endingOf(activity, outcome);
  const { projectId, head, staged, onOpenFile } = files;
  // The editor would show some other file for a path that does not exist (any more).
  const canOpen = ({ path }: Row) =>
    path !== undefined && (Object.hasOwn(staged, path) ? staged[path] !== null : head.files.some((file) => file.path === path));
  return (
    <div className="text-xs text-fg-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={id}
          onClick={() => { setIsOpen(!isOpen); }}
          className={cn(TOGGLE, "max-w-full border border-line bg-surface py-1 pr-3 pl-2 hover:bg-fg/[0.04]")}
        >
          <Chevron isOpen={isOpen} />
          <span className="sr-only">Activity:</span>{" "}
          <span className={cn("min-w-0 wrap-anywhere", current !== undefined && "shimmer-text")}>{summary}</span>
        </button>
        {cost}
      </div>
      <div id={id} hidden={!isOpen}>
        {isOpen && (
          <div className="mt-2 flex max-h-80 animate-fade-in flex-col gap-3 overflow-y-auto rounded-xl border border-line bg-surface p-3">
            {plan.length > 0 && (
              <Section title="Plan">
                {plan.map((headline) => <li key={headline} className="line-clamp-2 wrap-anywhere">{headline}</li>)}
              </Section>
            )}
            {inspected.length > 0 && (
              <Section title="Inspected">
                {inspected.map((row) => (
                  <FileRow key={row.path ?? row.label} row={row} onOpen={canOpen(row) ? onOpenFile : undefined} />
                ))}
              </Section>
            )}
            {edited.length > 0 && (
              <Section title="Edited">
                {edited.map((row) => (
                  <FileRow
                    key={row.path ?? row.label}
                    row={row}
                    onOpen={canOpen(row) ? onOpenFile : undefined}
                    onCompare={snapshotId !== null && row.status === "done" ? setCompared : undefined}
                  />
                ))}
              </Section>
            )}
            {(checks.length > 0 || ending) && (
              <Section title="Outcome">
                {checks.map((check, index) => (
                  <Line key={index} status={CHECKS[check].status}><span>{CHECKS[check].label}</span></Line>
                ))}
                {ending && <Line status={ending.status}><span>{ending.text}</span></Line>}
              </Section>
            )}
          </div>
        )}
      </div>
      {compared !== undefined && snapshotId !== null && (
        <SnapshotChanges
          projectId={projectId}
          snapshotId={snapshotId}
          headId={head.id}
          path={compared}
          onClose={() => { setCompared(undefined); }}
        />
      )}
    </div>
  );
}
