import { CircleUserRound } from "lucide-react";
import { useState } from "react";
import { Link, Outlet, useNavigate } from "react-router";
import { Logo } from "../brand/Logo.tsx";
import { Button } from "../components/ui/Button.tsx";
import { Menu } from "../components/ui/Menu.tsx";
import { messageOf } from "../lib/http.ts";
import { useAuth, useUser } from "./services.ts";

export function AccountMenu() {
  const auth = useAuth();
  const user = useUser();
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  const signOut = () => {
    setError(undefined);
    auth.logout().catch((cause: unknown) => { setError(messageOf(cause)); });
  };
  return (
    <>
      {error !== undefined && <span role="alert" className="text-danger-600">{error}</span>}
      <Menu
        trigger={
          <Button look="quiet" className="px-2" aria-label="Account"><CircleUserRound className="size-5" /></Button>
        }
        heading={user.email}
        items={[
          { label: "Plan and usage", onSelect: () => { void navigate("/billing"); } },
          { label: "Sign out", onSelect: signOut },
        ]}
      />
    </>
  );
}

/** The frame of every page but the workspace. */
export function AppShell() {
  return (
    <div className="min-h-full">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between px-5">
          <Link to="/" aria-label="Forge.ai, your projects" className="flex"><Logo /></Link>
          <AccountMenu />
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-5 py-10"><Outlet /></main>
    </div>
  );
}
