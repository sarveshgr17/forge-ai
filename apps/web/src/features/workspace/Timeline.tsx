import { type AiToolName, type ChatCheck, type ChatToolCall, ranOutOfSteps } from "@forge/shared";
import { Check, ChevronRight, LoaderCircle, Minus, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Markdown } from "./Markdown.tsx";
import type { Check as BuildCheck, Outcome, ToolCall, TurnStep } from "./useGeneration.ts";

/** More are hidden until the user asks for them. */
const MAX_PATHS = 3;

/** `cut` is a call that was still running when its turn ended. */
type RowStatus = ToolCall["status"] | "cut";

/** What comes before the paths. */
const VERBS: Record<Exclude<AiToolName, "list_files">, Record<RowStatus, string>> = {
  read_files: { started: "Reading", completed: "Read", failed: "Could not read", cut: "Did not finish reading" },
  write_file: { started: "Updating", completed: "Updated", failed: "Could not update", cut: "Did not finish updating" },
  delete_file: { started: "Deleting", completed: "Deleted", failed: "Could not delete", cut: "Did not finish deleting" },
};

const LISTING: Record<RowStatus, string> = {
  started: "Looking through the project",
  completed: "Looked through the project",
  failed: "Could not list the files",
  cut: "Did not finish looking through the project",
};

/** For a call whose files are not known. */
const WITHOUT_PATHS: Record<AiToolName, string> = {
  read_files: "Reading files",
  write_file: "Writing a file",
  delete_file: "Deleting a file",
  list_files: "Looking through the project",
};

const ICONS: Record<RowStatus, ReactNode> = {
  started: <LoaderCircle className="size-3.5 motion-safe:animate-spin" />,
  completed: <Check className="size-3.5 text-success" />,
  failed: <X className="size-3.5 text-danger-fg" />,
  cut: <Minus className="size-3.5" />,
};

const CHECKS: Record<BuildCheck | "cut", { status: RowStatus; label: string }> = {
  started: { status: "started", label: "Building the app to check it…" },
  passed: { status: "completed", label: "The app builds" },
  failed: { status: "failed", label: "The app did not build" },
  skipped: { status: "cut", label: "The app could not be checked" },
  cut: { status: "cut", label: "Did not finish checking the app" },
};

function CheckRow({ check, isLatest }: { check: BuildCheck | "cut"; isLatest: boolean }) {
  const { status, label } = CHECKS[check];
  return (
    <div data-check={check} className="flex items-start gap-2">
      <span className="mt-[3px] shrink-0">{ICONS[status]}</span>
      <span>{label}{check === "failed" && isLatest && ". Fixing it…"}</span>
    </div>
  );
}

function Paths({ paths }: { paths: string[] }) {
  const [isOpen, setIsOpen] = useState(false);
  const hidden = isOpen ? 0 : Math.max(0, paths.length - MAX_PATHS);
  return (
    <>
      <span className="font-mono text-xs text-fg-2">{paths.slice(0, paths.length - hidden).join(", ")}</span>
      {hidden > 0 && (
        <>
          {" "}
          <button type="button" className="underline underline-offset-2 hover:text-fg" onClick={() => { setIsOpen(true); }}>
            and {hidden} more
          </button>
        </>
      )}
    </>
  );
}

function labelOf({ name, paths }: ToolCall, status: RowStatus): ReactNode {
  if (name === "list_files") return LISTING[status];
  if (paths && paths.length > 0) return <>{VERBS[name][status]} <Paths paths={paths} /></>;
  if (paths && name === "read_files" && status === "completed") return "Found none of the requested files";
  return WITHOUT_PATHS[name];
}

/** What the AI thought and did, step by step. */
export function Timeline({ steps, isRunning = false, isThinking = false }: {
  steps: TurnStep[];
  isRunning?: boolean;
  /** In the last step. */
  isThinking?: boolean;
}) {
  if (steps.length === 0) return null;
  return (
    <ol aria-label="Progress" className="flex flex-col gap-2.5 text-[13px] text-fg-3">
      {steps.map(({ step, thinking, toolCalls, check }, index) => (
        <li key={step} className="flex flex-col gap-1.5">
          {thinking !== "" && (
            <details className="group">
              <summary className="flex w-fit cursor-pointer list-none items-center gap-2 hover:text-fg [&::-webkit-details-marker]:hidden">
                <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
                {isThinking && index === steps.length - 1 ? <span className="shimmer-text">Thinking…</span> : <span>Thought</span>}
              </summary>
              <div className="mt-1.5 ml-[7px] border-l border-line pl-3.5"><Markdown>{thinking}</Markdown></div>
            </details>
          )}
          {toolCalls.map((call) => {
            const status = call.status === "started" && !isRunning ? "cut" : call.status;
            return (
              <div key={call.id} data-tool={call.name} className="flex items-start gap-2">
                <span className="mt-[3px] shrink-0">{ICONS[status]}</span>
                <span className="min-w-0 wrap-anywhere">{labelOf(call, status)}</span>
              </div>
            );
          })}
          {check && (
            <CheckRow
              check={check === "started" && !isRunning ? "cut" : check}
              isLatest={isRunning && index === steps.length - 1}
            />
          )}
        </li>
      ))}
    </ol>
  );
}

/** The steps of a saved turn. What the AI thought is not saved, so it can only come from `live`. */
export function savedSteps(
  toolCalls: ChatToolCall[] = [],
  checks: ChatCheck[] = [],
  live: TurnStep[] = [],
): TurnStep[] {
  const steps = new Map<number, TurnStep>();
  for (const { step, thinking } of live) {
    if (thinking !== "") steps.set(step, { step, thinking, toolCalls: [] });
  }
  let latest = 1; // for calls that were saved without a step
  toolCalls.forEach(({ step = latest, ...call }, index) => {
    latest = step;
    const { thinking = "", toolCalls: before = [] } = steps.get(step) ?? {};
    steps.set(step, { step, thinking, toolCalls: [...before, { ...call, id: String(index) }] });
  });
  for (const { step, status } of checks) {
    steps.set(step, { ...(steps.get(step) ?? { step, thinking: "", toolCalls: [] }), check: status });
  }
  return [...steps.values()].sort((a, b) => a.step - b.step);
}

interface Ending {
  steps: TurnStep[];
  isThink?: boolean | undefined;
  wasCutShort?: boolean | undefined;
}

function warningOf({ steps, isThink, wasCutShort }: Ending): string | undefined {
  if (steps.findLast(({ check }) => check !== undefined)?.check === "failed") {
    return "The app still does not build. Send “continue” to let the AI go on fixing it.";
  }
  if (wasCutShort) {
    return "The AI reached its limit for one message, so this may be unfinished. Send “continue” to let it go on.";
  }
  if (ranOutOfSteps(steps.filter(({ toolCalls }) => toolCalls.length > 0), isThink)) {
    return "The AI ran out of steps, so this may be unfinished. Send “continue” to let it go on.";
  }
  return undefined;
}

/** For a turn that was saved although it may have left the app broken or half done. */
export function UnfinishedNotice(ending: Ending) {
  const warning = warningOf(ending);
  if (warning === undefined) return null;
  return (
    <p className="flex items-start gap-2 rounded-xl bg-warning/15 px-3 py-2 text-xs text-warning-fg">
      <TriangleAlert className="mt-px size-3.5 shrink-0" />
      <span>{warning}</span>
    </p>
  );
}

const DISCARDED = "File changes from this turn were discarded.";

const Cost = ({ tokens }: { tokens: number }) => (
  <span className="whitespace-nowrap tabular-nums">{tokens.toLocaleString("en")} tokens</span>
);

/** Whether the files of a turn were kept, and what it cost. */
export function OutcomeLine({ outcome, isEmpty, tokens = 0 }: {
  outcome: Outcome;
  isEmpty: boolean;
  tokens?: number | undefined;
}) {
  const cost = tokens > 0 && <Cost tokens={tokens} />;
  const line = (icon: ReactNode, text: string) => (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-3">
      {icon}<span>{text}</span>{cost && <><span aria-hidden>·</span>{cost}</>}
    </p>
  );
  switch (outcome.type) {
    case "committed":
      return line(
        ICONS.completed,
        outcome.version === undefined ? "Saved as a new version." : `Committed snapshot v${String(outcome.version)}`,
      );
    case "stopped": return line(ICONS.failed, `Stopped. ${DISCARDED}`);
    case "failed": return line(ICONS.failed, `This turn did not finish. ${DISCARDED}`);
    case "unchanged":
      if (!isEmpty) return cost && <p className="text-xs text-fg-3">{cost}</p>;
      return <p className="flex gap-2 text-xs text-fg-3"><span>No reply.</span>{cost}</p>;
    case "unknown": return null; // the error says so
  }
}
