import { DropdownMenu } from "radix-ui";
import type { ReactNode } from "react";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  isDanger?: boolean;
}

export function Menu({ trigger, heading, items }: { trigger: ReactNode; heading?: string; items: MenuItem[] }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="z-50 min-w-44 rounded-lg border border-line bg-white p-1 shadow-lg"
        >
          {heading !== undefined && (
            <DropdownMenu.Label className="px-2.5 py-1.5 text-ink-500">{heading}</DropdownMenu.Label>
          )}
          {items.map(({ label, onSelect, isDanger = false }) => (
            <DropdownMenu.Item
              key={label}
              onSelect={onSelect}
              className={`cursor-pointer rounded-md px-2.5 py-1.5 outline-none data-highlighted:bg-brand-50 ${isDanger ? "text-danger-600" : ""}`}
            >
              {label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
