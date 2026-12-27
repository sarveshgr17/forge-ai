import { Command } from "cmdk";
import { FolderKanban, House, LayoutTemplate, LogOut, type LucideIcon, Moon, Plus, Search, Settings, Sun } from "lucide-react";
import { Dialog } from "radix-ui";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { Kbd } from "../components/ui/Kbd.tsx";
import { ProjectNameDialog } from "../features/projects/ProjectNameDialog.tsx";
import { byPin, useProjects } from "../features/projects/queries.ts";
import { timeAgo } from "../lib/time.ts";
import { usePrefs } from "./prefs.tsx";
import { useSignOut } from "./services.ts";
import { useTheme } from "./theme.tsx";

interface CommandsState {
  openPalette: () => void;
  /** Asks for a name, and opens the new project. */
  createProject: () => void;
}

const CommandsContext = createContext<CommandsState | undefined>(undefined);

export function useCommands(): CommandsState {
  const commands = useContext(CommandsContext);
  if (!commands) throw new Error("This page is not behind the sign-in");
  return commands;
}

const GROUP =
  "**:[[cmdk-group-heading]]:px-2.5 **:[[cmdk-group-heading]]:pt-2 **:[[cmdk-group-heading]]:pb-1 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-fg-4";

function Item({
  Icon,
  label,
  value = label,
  hint,
  onSelect,
}: {
  Icon: LucideIcon;
  label: string;
  /** What a search looks at. */
  value?: string;
  hint?: string;
  onSelect: () => void;
}) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className="flex cursor-default items-center gap-3 rounded-xl px-2.5 py-2 text-fg-2 outline-none select-none data-[selected=true]:bg-fg/[0.06] data-[selected=true]:text-fg"
    >
      <Icon className="size-4 shrink-0 text-fg-3" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint !== undefined && <span className="shrink-0 text-xs text-fg-4">{hint}</span>}
    </Command.Item>
  );
}

function Palette({ onClose, onCreate }: { onClose: () => void; onCreate: () => void }) {
  const navigate = useNavigate();
  const signOut = useSignOut();
  const { resolved, setTheme } = useTheme();
  const { prefs } = usePrefs();
  const projects = useProjects();
  const closeAnd = (action: () => void) => () => {
    onClose();
    action();
  };
  const goTo = (path: string) => closeAnd(() => { void navigate(path); });
  const other = resolved === "dark" ? "light" : "dark";
  return (
    <Dialog.Root open onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-60 animate-fade-in bg-black/40 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[13svh] left-1/2 z-60 w-[calc(100vw-2rem)] max-w-[580px] -translate-x-1/2 animate-fade-in overflow-hidden rounded-2xl border border-line bg-surface shadow-float outline-none"
        >
          <Dialog.Title className="sr-only">Command menu</Dialog.Title>
          <Command label="Command menu" loop>
            <div className="flex items-center gap-2.5 border-b border-line px-4">
              <Search className="size-4 shrink-0 text-fg-4" />
              <Command.Input
                placeholder="Search projects and actions…"
                className="h-12 min-w-0 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-fg-4"
              />
              <Kbd>Esc</Kbd>
            </div>
            <Command.List className="max-h-[min(400px,60svh)] overflow-y-auto p-2">
              <Command.Empty className="px-3 py-10 text-center text-fg-3">No results found.</Command.Empty>
              <Command.Group heading="Actions" className={GROUP}>
                <Item Icon={Plus} label="New project" onSelect={closeAnd(onCreate)} />
                <Item Icon={House} label="Home" value="home dashboard" onSelect={goTo("/dashboard")} />
                <Item Icon={FolderKanban} label="All projects" onSelect={goTo("/projects")} />
                <Item Icon={LayoutTemplate} label="Templates" onSelect={goTo("/templates")} />
                <Item Icon={Settings} label="Settings" onSelect={goTo("/settings")} />
                <Item
                  Icon={other === "dark" ? Moon : Sun}
                  label={`Switch to ${other} mode`}
                  value="theme switch dark light mode"
                  onSelect={closeAnd(() => { setTheme(other); })}
                />
                <Item Icon={LogOut} label="Sign out" value="sign out log out" onSelect={closeAnd(signOut)} />
              </Command.Group>
              {projects.data && projects.data.length > 0 && (
                <Command.Group heading="Projects" className={GROUP}>
                  {byPin(projects.data, prefs.pinned).map(({ id, name, updatedAt }) => (
                    <Item
                      key={id}
                      Icon={FolderKanban}
                      label={name}
                      value={`${name} ${id}`}
                      hint={timeAgo(updatedAt)}
                      onSelect={goTo(`/projects/${id}`)}
                    />
                  ))}
                </Command.Group>
              )}
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** What can be done from every page: the command menu, on Ctrl+K, and a new project. */
export function Commands({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState<"palette" | "new-project">();
  const close = () => { setOpen(undefined); };
  const commands = useMemo<CommandsState>(() => ({
    openPalette: () => { setOpen("palette"); },
    createProject: () => { setOpen("new-project"); },
  }), []);
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      // In the code editor, Ctrl+K begins shortcuts of its own.
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      setOpen((before) => {
        if (before === undefined) return "palette";
        return before === "palette" ? undefined : before;
      });
    };
    window.addEventListener("keydown", listen);
    return () => { window.removeEventListener("keydown", listen); };
  }, []);
  return (
    <CommandsContext.Provider value={commands}>
      {children}
      {open === "palette" && <Palette onClose={close} onCreate={commands.createProject} />}
      {open === "new-project" && (
        <ProjectNameDialog
          title="New project"
          action="Create"
          onClose={close}
          onDone={({ id }) => {
            close();
            void navigate(`/projects/${id}`);
          }}
        />
      )}
    </CommandsContext.Provider>
  );
}
