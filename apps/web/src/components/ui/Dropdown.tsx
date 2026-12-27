import { Check } from "lucide-react";
import { DropdownMenu as Menu } from "radix-ui";
import type { ComponentPropsWithoutRef } from "react";
import { cn } from "../../lib/cn.ts";

export const Dropdown = Menu.Root;
export const DropdownTrigger = Menu.Trigger;
export const DropdownRadioGroup = Menu.RadioGroup;

export function DropdownContent({ className, ...props }: ComponentPropsWithoutRef<typeof Menu.Content>) {
  return (
    <Menu.Portal>
      <Menu.Content
        sideOffset={6}
        align="start"
        collisionPadding={8}
        className={cn(
          "z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-44 origin-(--radix-dropdown-menu-content-transform-origin) animate-pop-in overflow-y-auto rounded-xl border border-line bg-surface p-1 text-sm text-fg shadow-float",
          className,
        )}
        {...props}
      />
    </Menu.Portal>
  );
}

const ITEM =
  "relative flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none transition-colors data-disabled:pointer-events-none data-disabled:opacity-45 data-highlighted:bg-fg/[0.06] [&_svg]:shrink-0 [&_svg]:text-fg-3";
const DANGER = "text-danger-fg data-highlighted:bg-danger/10 [&_svg]:text-danger-fg";

export function DropdownItem({
  isDanger = false,
  className,
  ...props
}: ComponentPropsWithoutRef<typeof Menu.Item> & { isDanger?: boolean }) {
  return <Menu.Item className={cn(ITEM, isDanger && DANGER, className)} {...props} />;
}

export function DropdownRadioItem({ className, children, ...props }: ComponentPropsWithoutRef<typeof Menu.RadioItem>) {
  return (
    <Menu.RadioItem className={cn(ITEM, "pr-8", className)} {...props}>
      {children}
      <Menu.ItemIndicator className="absolute right-2.5"><Check className="size-3.5" /></Menu.ItemIndicator>
    </Menu.RadioItem>
  );
}

export const DropdownLabel = (props: ComponentPropsWithoutRef<typeof Menu.Label>) => (
  <Menu.Label className="px-2.5 py-1.5 text-xs font-medium text-fg-4" {...props} />
);
export const DropdownSeparator = () => <Menu.Separator className="-mx-1 my-1 h-px bg-line" />;
