import { Info, LoaderCircle, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";
import { Button } from "./Button.tsx";

const TONES = {
  danger: "bg-danger/10 text-danger-fg",
  warn: "bg-warning/15 text-warning-fg",
  info: "bg-accent/10 text-accent-fg",
};

/** A message, and what can be done about it. All but `info` are announced at once. */
export function Notice({
  tone = "danger",
  actions,
  className,
  children,
}: {
  tone?: keyof typeof TONES;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const Icon = tone === "info" ? Info : TriangleAlert;
  return (
    <div
      role={tone === "info" ? "status" : "alert"}
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-3.5 py-2.5 text-sm", TONES[tone], className)}
    >
      <Icon className="size-4 shrink-0" />
      <div className="min-w-40 flex-1 wrap-break-word">{children}</div>
      {actions}
    </div>
  );
}

/** A whole panel that could not load. */
export function LoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
      <span className="grid size-12 place-items-center rounded-2xl bg-danger/10 text-danger-fg">
        <TriangleAlert className="size-5" />
      </span>
      <p className="text-fg-2">{message}</p>
      {onRetry && <Button onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" className="flex h-full items-center justify-center gap-2 p-6 text-fg-3">
      <LoaderCircle className="size-4 animate-spin" />
      {label}…
    </div>
  );
}
