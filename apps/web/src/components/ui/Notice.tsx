import type { ReactNode } from "react";
import { Button } from "./Button.tsx";

const TONES = {
  danger: "border-danger-600/25 bg-danger-50 text-danger-600",
  warn: "border-warn-700/25 bg-warn-50 text-warn-700",
  info: "border-brand-300/40 bg-brand-50 text-brand-700",
};

/** A message, and what can be done about it. All but `info` are announced at once. */
export function Notice({
  tone = "danger",
  actions,
  className = "",
  children,
}: {
  tone?: keyof typeof TONES;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      role={tone === "info" ? "status" : "alert"}
      className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3 py-2 ${TONES[tone]} ${className}`}
    >
      <div className="min-w-40 flex-1">{children}</div>
      {actions}
    </div>
  );
}

/** A whole panel that could not load. */
export function LoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-ink-700">{message}</p>
      {onRetry && <Button onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" className="flex h-full items-center justify-center p-6 text-ink-500">
      <span className="motion-safe:animate-pulse">{label}…</span>
    </div>
  );
}
