import { type ChatCheck, type ChatToolCall, ranOutOfSteps } from "@forge/shared";
import { TriangleAlert } from "lucide-react";
import { Button } from "../../components/ui/Button.tsx";
import type { TurnStep } from "./useGeneration.ts";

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
  isOutOfTokens?: boolean | undefined;
}

function warningOf({ steps, isThink, wasCutShort, isOutOfTokens }: Ending): string | undefined {
  const isBroken = steps.findLast(({ check }) => check !== undefined)?.check === "failed";
  if (isOutOfTokens) {
    const state = isBroken ? "and the app does not build yet" : "so this may be unfinished";
    return `Today’s AI limit was reached, ${state}. File changes so far are saved. The limit resets at midnight UTC.`;
  }
  if (isBroken) return "The app still does not build.";
  if (wasCutShort) return "The AI had to stop early, so this may be unfinished.";
  if (ranOutOfSteps(steps.filter(({ toolCalls }) => toolCalls.length > 0), isThink)) {
    return "The AI ran out of steps, so this may be unfinished.";
  }
  return undefined;
}

/** For a turn that was saved although it may have left the app broken or half done. */
export function UnfinishedNotice({ onContinue, ...ending }: Ending & {
  /** Missing if the user cannot go on from here. */
  onContinue?: (() => void) | undefined;
}) {
  const warning = warningOf(ending);
  if (warning === undefined) return null;
  return (
    <div className="flex items-start gap-2 rounded-xl bg-warning/15 px-3 py-2 text-xs text-warning-fg">
      <TriangleAlert className="mt-px size-3.5 shrink-0" />
      <p className="min-w-0 flex-1">{warning}</p>
      {onContinue && <Button size="sm" className="-my-0.5 shrink-0" onClick={onContinue}>Continue</Button>}
    </div>
  );
}
