import { Keyboard, LogOut } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useSignOut, useUser } from "../../app/services.ts";
import { ShortcutsDialog } from "../../app/ShortcutsDialog.tsx";
import { type Theme, useTheme } from "../../app/theme.tsx";
import { THEMES } from "../../app/ThemeToggle.tsx";
import { Avatar } from "../../components/ui/Avatar.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { cn } from "../../lib/cn.ts";
import { DeleteAccount, EmailForm, NameForm, PasswordForm, SignOutOthers } from "./AccountForms.tsx";
import { Card } from "./SettingsLayout.tsx";

const LIGHT = (
  <span className="block size-full bg-[#fbfaf8] p-2">
    <span className="mb-1.5 block h-1.5 w-8 rounded-full bg-black/25" />
    <span className="block h-6 rounded-md bg-white shadow-xs ring-1 ring-black/5" />
  </span>
);
const DARK = (
  <span className="block dark size-full bg-canvas p-2">
    <span className="mb-1.5 block h-1.5 w-8 rounded-full bg-white/40" />
    <span className="block h-6 rounded-md bg-surface ring-1 ring-white/10" />
  </span>
);
const PICTURES: Record<Theme, ReactNode> = {
  light: LIGHT,
  dark: DARK,
  system: (
    <span className="relative block size-full">
      {LIGHT}
      <span className="absolute inset-0 [clip-path:polygon(100%_0,100%_100%,0_100%)]">{DARK}</span>
    </span>
  ),
};

function ThemeChoice() {
  const { theme, setTheme } = useTheme();
  return (
    <fieldset className="grid grid-cols-3 gap-3">
      <legend className="sr-only">Theme</legend>
      {THEMES.map(({ value, label, Icon }) => (
        <label
          key={value}
          className={cn(
            "relative cursor-pointer rounded-xl border border-line p-1.5 transition-[border-color,box-shadow] hover:border-line-strong has-focus-visible:ring-2 has-focus-visible:ring-accent/60",
            theme === value && "border-accent ring-2 ring-accent/25 hover:border-accent",
          )}
        >
          <input
            type="radio"
            name="theme"
            value={value}
            checked={theme === value}
            onChange={() => { setTheme(value); }}
            className="sr-only"
          />
          <span className="block aspect-[16/10] overflow-hidden rounded-lg border border-line">{PICTURES[value]}</span>
          <span className="flex items-center gap-1.5 px-1.5 pt-2 pb-1 font-medium text-fg-heading">
            <Icon className="size-3.5 text-fg-3" />{label}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function AccountPage() {
  const user = useUser();
  const signOut = useSignOut();
  const [hasShortcuts, setHasShortcuts] = useState(false);
  return (
    <>
      <h2 className="sr-only">Account</h2>
      <Card title="Profile">
        <div className="flex items-center gap-4">
          <Avatar name={user.name} email={user.email} size={56} />
          <div className="min-w-0">
            <p className="truncate font-medium text-fg-heading">{user.name}</p>
            <p className="truncate text-fg-3">{user.email}</p>
          </div>
        </div>
        <div className="mt-5"><NameForm /></div>
      </Card>
      <Card title="Email address" description="We send a link to the new address. It changes once you open that."><EmailForm /></Card>
      <Card title="Password" description="Your other devices are signed out."><PasswordForm /></Card>
      <Card title="Appearance" description="System follows your device."><ThemeChoice /></Card>
      <Card title="Session">
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => { setHasShortcuts(true); }}><Keyboard className="size-4" />Keyboard shortcuts</Button>
          <Button onClick={signOut}><LogOut className="size-4" />Sign out</Button>
          <SignOutOthers />
        </div>
      </Card>
      <Card title="Delete account" description="Deletes your account and every project that only you own."><DeleteAccount /></Card>
      {hasShortcuts && <ShortcutsDialog onClose={() => { setHasShortcuts(false); }} />}
    </>
  );
}
