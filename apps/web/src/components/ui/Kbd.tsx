import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";

export function Kbd({ children, isInverse = false }: { children: ReactNode; isInverse?: boolean }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-md px-1 font-sans text-[11px] leading-none font-medium",
        isInverse ? "bg-fg-inverse/15 text-fg-inverse" : "border border-line bg-well text-fg-3",
      )}
    >
      {children}
    </kbd>
  );
}
