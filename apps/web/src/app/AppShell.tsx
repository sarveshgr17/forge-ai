import { Menu } from "lucide-react";
import { Dialog } from "radix-ui";
import { useCallback, useEffect, useState } from "react";
import { Outlet } from "react-router";
import { Logo } from "../brand/Logo.tsx";
import { Button } from "../components/ui/Button.tsx";
import { VerifyNotice } from "../features/auth/VerifyNotice.tsx";
import { usePrefs } from "./prefs.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { ThemeToggle } from "./ThemeToggle.tsx";

/** The frame of every page but the workspace: a sidebar, which is a drawer on small screens. */
export function AppShell() {
  const { prefs, update } = usePrefs();
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const toggle = useCallback(() => {
    update(({ isSidebarCollapsed }) => ({ isSidebarCollapsed: !isSidebarCollapsed }));
  }, [update]);
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      const isShortcut = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;
      if (!isShortcut || event.key.toLowerCase() !== "b") return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", listen);
    return () => { window.removeEventListener("keydown", listen); };
  }, [toggle]);

  return (
    <div className="flex h-svh bg-depth">
      <div className="hidden md:block"><Sidebar isCollapsed={prefs.isSidebarCollapsed} onToggle={toggle} /></div>
      <Dialog.Root open={isDrawerOpen} onOpenChange={setIsDrawerOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 animate-fade-in bg-black/40 md:hidden" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-50 animate-fade-in shadow-float outline-none md:hidden"
          >
            <Dialog.Title className="sr-only">Navigation</Dialog.Title>
            <Sidebar onNavigate={() => { setIsDrawerOpen(false); }} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <div className="flex min-w-0 flex-1 flex-col md:py-2 md:pr-2">
        <header className="flex h-12 shrink-0 items-center justify-between px-3 md:hidden">
          <div className="flex items-center gap-1">
            <Button look="quiet" size="icon" aria-label="Open navigation" onClick={() => { setIsDrawerOpen(true); }}>
              <Menu className="size-5" />
            </Button>
            <Logo to="/dashboard" />
          </div>
          <ThemeToggle />
        </header>
        {/* `relative`, or what is hidden within would make the page itself scroll. */}
        <main className="relative min-h-0 flex-1 overflow-y-auto bg-canvas md:rounded-2xl md:border md:border-line md:shadow-surface">
          <VerifyNotice className="m-3 mb-0" />
          <Outlet />
        </main>
      </div>
    </div>
  );
}
