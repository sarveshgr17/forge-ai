import { CreditCard, Keyboard, LogOut, Settings } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useNavigate } from "react-router";
import { Avatar } from "../components/ui/Avatar.tsx";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownSeparator,
  DropdownTrigger,
} from "../components/ui/Dropdown.tsx";
import { useSignOut, useUser } from "./services.ts";
import { ShortcutsDialog } from "./ShortcutsDialog.tsx";
import { ThemeItems } from "./ThemeToggle.tsx";

export function UserMenu({
  trigger,
  side,
  extra,
}: {
  trigger: ReactNode;
  side: "top" | "right" | "bottom";
  /** Items above those of the account. */
  extra?: ReactNode;
}) {
  const user = useUser();
  const signOut = useSignOut();
  const navigate = useNavigate();
  const [hasShortcuts, setHasShortcuts] = useState(false);
  return (
    <>
      <Dropdown>
        <DropdownTrigger asChild>{trigger}</DropdownTrigger>
        <DropdownContent side={side} className="w-64">
          {extra !== undefined && <>{extra}<DropdownSeparator /></>}
          <div className="flex items-center gap-2.5 px-2.5 py-2">
            <Avatar name={user.name} email={user.email} size={32} />
            <div className="min-w-0">
              <p className="truncate font-medium text-fg-heading">{user.name}</p>
              <p className="truncate text-xs text-fg-3">{user.email}</p>
            </div>
          </div>
          <DropdownSeparator />
          <DropdownItem onSelect={() => { void navigate("/settings"); }}><Settings className="size-4" />Settings</DropdownItem>
          <DropdownItem onSelect={() => { void navigate("/billing"); }}><CreditCard className="size-4" />Plan and usage</DropdownItem>
          <DropdownItem onSelect={() => { setHasShortcuts(true); }}><Keyboard className="size-4" />Keyboard shortcuts</DropdownItem>
          <DropdownSeparator />
          <DropdownLabel>Appearance</DropdownLabel>
          <ThemeItems />
          <DropdownSeparator />
          <DropdownItem onSelect={signOut}><LogOut className="size-4" />Sign out</DropdownItem>
        </DropdownContent>
      </Dropdown>
      {hasShortcuts && <ShortcutsDialog onClose={() => { setHasShortcuts(false); }} />}
    </>
  );
}
