import type { AiToolName } from "@forge/shared";
import type { Check, Outcome, StagedFiles, ToolCall, TurnStep } from "./useGeneration.ts";

/** `cut` was still running when its turn ended. */
export type RowStatus = "running" | "done" | "failed" | "cut";

export interface Row {
  /** Missing if the label says it all. */
  path?: string | undefined;
  label: string;
  status: RowStatus;
}

/** What a turn did, with each file once per list (D109). */
export interface Activity {
  /** The headline of the latest thought. */
  thought: string | undefined;
  /** The headlines of all steps. */
  plan: string[];
  inspected: Row[];
  edited: Row[];
  checks: (Check | "cut")[];
  /** What is going on right now. */
  current: string | undefined;
}

type Verb = "read" | "update" | "delete";

const VERBS: Record<Verb, Record<RowStatus, string>> = {
  read: { running: "Reading", done: "Read", failed: "Could not read", cut: "Did not finish reading" },
  update: { running: "Updating", done: "Updated", failed: "Could not update", cut: "Did not finish updating" },
  delete: { running: "Deleting", done: "Deleted", failed: "Could not delete", cut: "Did not finish deleting" },
};

const VERB_OF: Record<Exclude<AiToolName, "list_files">, Verb> = {
  read_files: "read",
  write_file: "update",
  edit_file: "update",
  enable_backend: "update",
  delete_file: "delete",
};

/** For calls whose files are not known. */
const WITHOUT_PATHS: Record<AiToolName, Record<RowStatus, string>> = {
  read_files: { running: "Reading files", done: "Found none of the requested files", failed: "Could not read files", cut: "Did not finish reading files" },
  write_file: { running: "Writing a file", done: "Wrote a file", failed: "Could not write a file", cut: "Did not finish writing a file" },
  edit_file: { running: "Editing a file", done: "Edited a file", failed: "Could not edit a file", cut: "Did not finish editing a file" },
  enable_backend: { running: "Setting up the database", done: "Set up the database", failed: "Could not set up the database", cut: "Did not finish setting up the database" },
  delete_file: { running: "Deleting a file", done: "Deleted a file", failed: "Could not delete a file", cut: "Did not finish deleting a file" },
  list_files: { running: "Looking through the project", done: "Looked through the project", failed: "Could not list the files", cut: "Did not finish looking through the project" },
};

const plain = (text: string) => text.replace(/[*`]/g, "").trim();

/** The gist of a thought: its latest heading, or else its first sentence. */
export function headlineOf(thinking: string): string | undefined {
  const headings = thinking.split(/\r?\n/).flatMap((line) => {
    const [, bold, heading] = /^\s*(?:\*\*([^*]+)\*\*|#{1,6}\s+(.+?))\s*$/.exec(line) ?? [];
    return bold ?? heading ?? [];
  });
  const text = thinking.trim();
  // A heading that is still being written.
  if (headings.length === 0 && /^\*\*[^*]*\*?$/.test(text)) return undefined;
  const headline = plain(headings.at(-1) ?? /^.*?[.!?](?=\s|$)/s.exec(text)?.[0] ?? text);
  return headline === "" ? undefined : headline;
}

const statusOf = ({ status }: ToolCall, isRunning: boolean): RowStatus =>
  status === "completed" ? "done" : status === "failed" ? "failed" : isRunning ? "running" : "cut";

/** What counts if there were several calls for the same file. Of equals, the last one does. */
const RANK: Record<RowStatus, number> = { running: 3, done: 2, cut: 1, failed: 0 };

function add(rows: Map<string, Row>, key: string, row: Row): void {
  const known = rows.get(key);
  if (!known || RANK[row.status] >= RANK[known.status]) rows.set(key, row);
}

function currentOf(steps: TurnStep[]): string | undefined {
  const call = steps.flatMap(({ toolCalls }) => toolCalls).findLast(({ status }) => status === "started");
  if (call) {
    const { name, paths: [first, ...rest] = [] } = call;
    if (name === "list_files" || first === undefined) return WITHOUT_PATHS[name].running;
    const more = rest.length > 0 ? ` and ${String(rest.length)} more` : "";
    return `${VERBS[VERB_OF[name]].running} ${first}${more}`;
  }
  const check = steps.at(-1)?.check;
  if (check === "started") return "Building the app to check it…";
  if (check === "failed") return "The app did not build. Fixing it…";
  return undefined;
}

export function activityOf(steps: TurnStep[], staged: StagedFiles, isRunning: boolean): Activity {
  const inspected = new Map<string, Row>();
  const edited = new Map<string, Row>();
  const calls = steps.flatMap(({ toolCalls }) => toolCalls);
  for (const call of calls) {
    const { name, paths = [] } = call;
    const status = statusOf(call, isRunning);
    const rows = name === "list_files" || name === "read_files" ? inspected : edited;
    if (name !== "list_files" && paths.length > 0) {
      const verb = VERBS[VERB_OF[name]];
      for (const path of paths) add(rows, `file ${path}`, { path, status, label: verb[status] });
    } else if (name === "list_files" || !calls.some((one) => one.name === name && one.status === "completed" && one.paths?.length)) {
      add(rows, `call ${name}`, { status, label: WITHOUT_PATHS[name][status] });
    }
  }
  // A file arrives a moment before its call ends.
  for (const [path, content] of Object.entries(staged)) {
    const label = VERBS[content === null ? "delete" : "update"].done;
    add(edited, `file ${path}`, { path, status: "done", label });
  }
  const headlines = steps.flatMap(({ thinking }) => headlineOf(thinking) ?? []);
  return {
    thought: headlines.at(-1),
    plan: [...new Set(headlines)],
    inspected: [...inspected.values()],
    edited: [...edited.values()],
    checks: steps.flatMap(({ check }) => (check === "started" && !isRunning ? "cut" : check ?? [])),
    current: isRunning ? currentOf(steps) : undefined,
  };
}

const filesDone = (rows: Row[]) => rows.filter(({ path, status }) => path !== undefined && status === "done").length;
const count = (verb: string, files: number) => (files === 0 ? [] : [`${verb} ${String(files)} ${files === 1 ? "file" : "files"}`]);

export const hasEdits = ({ edited }: Activity) => filesDone(edited) > 0;

function endingOf(activity: Activity, outcome: Outcome | undefined): string[] {
  switch (outcome?.type) {
    case "committed":
      return [outcome.version === undefined ? "Saved as a new version" : `Snapshot v${String(outcome.version)}`];
    case "stopped": return [hasEdits(activity) ? "Discarded staged changes (aborted)" : "Stopped"];
    case "failed": return [hasEdits(activity) ? "Discarded staged changes (error)" : "Did not finish"];
    case "unchanged": return hasEdits(activity) ? ["No files changed in the end"] : [];
    default: return []; // the server may have committed, so there is nothing to claim
  }
}

/** The turn in one line, or undefined if it did nothing. */
export function summaryOf(activity: Activity, outcome?: Outcome): string | undefined {
  const { inspected, edited, checks } = activity;
  const explored = count("Explored", filesDone(inspected));
  const looked = inspected.filter(({ path, status }) => path === undefined && status === "done").map(({ label }) => label);
  const parts = [
    ...(explored.length > 0 ? explored : looked.slice(0, 1)),
    ...count("Updated", filesDone(edited)),
    ...endingOf(activity, outcome),
  ];
  if (parts.length > 0) return parts.join(" · ");
  return inspected.length + edited.length + checks.length > 0 ? "Activity" : undefined;
}
