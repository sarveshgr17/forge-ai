import { Tooltip } from "radix-ui";
import type { ReactNode } from "react";
import { Kbd } from "./Kbd.tsx";

/** A hint on hover and focus. Wraps one element that can have the focus. */
export function Tip({
  label,
  side = "bottom",
  shortcut = [],
  children,
}: {
  label: string;
  side?: "top" | "right" | "bottom" | "left";
  shortcut?: string[];
  children: ReactNode;
}) {
  return (
    <Tooltip.Provider delayDuration={300} skipDelayDuration={150}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side={side}
            sideOffset={6}
            className="z-70 flex animate-fade-in items-center gap-2 rounded-lg bg-inverse px-2.5 py-1.5 text-xs font-medium text-fg-inverse shadow-float"
          >
            {label}
            {shortcut.length > 0 && (
              <span className="flex gap-1">{shortcut.map((key) => <Kbd key={key} isInverse>{key}</Kbd>)}</span>
            )}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
