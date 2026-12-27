import { useEffect, useState } from "react";

const TYPE_MS = 48;
const DELETE_MS = 9;
const HOLD_MS = 1800;
const PAUSE_MS = 400;

/** What is on the screen `elapsed` ms after the first line began. */
function textAt(lines: readonly string[], elapsed: number): string {
  const lengths = lines.map((line) => line.length * (TYPE_MS + DELETE_MS) + HOLD_MS + PAUSE_MS);
  let rest = elapsed % lengths.reduce((sum, length) => sum + length, 0);
  for (const [index, line] of lines.entries()) {
    const length = lengths[index] ?? 0;
    if (rest >= length) {
      rest -= length;
      continue;
    }
    const typed = Math.floor(rest / TYPE_MS);
    const deleted = Math.max(0, Math.floor((rest - line.length * TYPE_MS - HOLD_MS) / DELETE_MS));
    return line.slice(0, Math.max(0, Math.min(typed, line.length) - deleted));
  }
  return "";
}

/** Types out each line, deletes it, and goes on to the next. Those who prefer less motion see the first. */
export function useTypewriter(lines: readonly string[], isEnabled: boolean): string {
  const [isStill] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [text, setText] = useState("");
  const isRunning = isEnabled && !isStill;
  useEffect(() => {
    if (!isRunning) return;
    const startedAt = performance.now();
    let frame = requestAnimationFrame(function draw(now) {
      setText(textAt(lines, Math.max(0, now - startedAt)));
      frame = requestAnimationFrame(draw);
    });
    return () => { cancelAnimationFrame(frame); };
  }, [lines, isRunning]);
  return isRunning ? text : (lines[0] ?? "");
}
