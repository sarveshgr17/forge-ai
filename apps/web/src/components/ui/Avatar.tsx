import { cn } from "../../lib/cn.ts";
import { pick } from "../../lib/pick.ts";

const COLORS = [
  "#1a73e8", // blue
  "#d93025", // red
  "#188038", // green
  "#9334e6", // purple
  "#007b83", // teal
  "#c2185b", // magenta
  "#3949ab", // indigo
  "#e37400", // deep amber
  "#5f6368", // slate
  "#00897b", // emerald teal
] as const;

/** An initial on a flat colour, which is always the same for the same account, in both themes. */
export function Avatar({ name, email, size = 28, className }: { name: string; email: string; size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full font-semibold select-none", className)}
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.42),
        color: "#ffffff",
        backgroundColor: pick(COLORS, email.toLowerCase()),
      }}
    >
      {(Array.from(name.trim())[0] ?? "?").toUpperCase()}
    </span>
  );
}
