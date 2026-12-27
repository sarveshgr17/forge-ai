import type { Project } from "@forge/shared";
import { ChevronsUpDown, FolderKanban, House, LayoutTemplate, type LucideIcon, PanelLeft, Pin, Plus, Search } from "lucide-react";
import type { ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { Logo } from "../brand/Logo.tsx";
import { Avatar } from "../components/ui/Avatar.tsx";
import { Button } from "../components/ui/Button.tsx";
import { Skeleton } from "../components/ui/Skeleton.tsx";
import { Tip } from "../components/ui/Tip.tsx";
import { ProjectMenu } from "../features/projects/ProjectMenu.tsx";
import { byLastViewed, useProjects } from "../features/projects/queries.ts";
import { cn } from "../lib/cn.ts";
import { MOD_KEY } from "../lib/platform.ts";
import { useCommands } from "./Commands.tsx";
import { usePrefs } from "./prefs.tsx";
import { useUser } from "./services.ts";
import { UserMenu } from "./UserMenu.tsx";

const RECENT = 6;
const ROW =
  "flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-sm text-fg-2 outline-none transition-colors hover:bg-fg/[0.06] hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/50";
const ACTIVE = "bg-fg/[0.07] font-medium text-fg-heading";

function NavItem({
  Icon,
  label,
  hint,
  isCollapsed,
  to,
  onClick,
}: {
  Icon: LucideIcon;
  label: string;
  hint?: string;
  isCollapsed: boolean;
  /** Without it this is a button. */
  to?: string;
  onClick: () => void;
}) {
  const row = cn(ROW, isCollapsed && "justify-center px-0");
  const content = (
    <>
      <Icon className="size-[17px] shrink-0" />
      <span className={isCollapsed ? "sr-only" : "flex-1 truncate text-left"}>{label}</span>
      {!isCollapsed && hint !== undefined && <span aria-hidden="true" className="text-xs text-fg-4">{hint}</span>}
    </>
  );
  const item = to === undefined ? (
    <button type="button" className={row} onClick={onClick}>{content}</button>
  ) : (
    <NavLink to={to} end onClick={onClick} className={({ isActive }) => cn(row, isActive && ACTIVE)}>{content}</NavLink>
  );
  return isCollapsed ? <Tip label={label} side="right">{item}</Tip> : item;
}

function ProjectItem({ project, isPinned, onNavigate }: { project: Project; isPinned: boolean; onNavigate: () => void }) {
  return (
    <li className="group/item relative">
      <Link to={`/projects/${project.id}`} onClick={onNavigate} className={cn(ROW, "pr-8")}>
        <span className="grid size-[17px] shrink-0 place-items-center">
          {isPinned ? <Pin className="size-3.5 text-fg-4" /> : <span className="size-1.5 rounded-full bg-fg-4/70" />}
        </span>
        <span className="truncate">{project.name}</span>
      </Link>
      <div className="absolute top-0.5 right-1 opacity-0 transition-opacity group-hover/item:opacity-100 focus-within:opacity-100 has-data-[state=open]:opacity-100 pointer-coarse:opacity-100">
        <ProjectMenu project={project} hasMembers align="start" />
      </div>
    </li>
  );
}

const SectionTitle = ({ children }: { children: ReactNode }) => (
  <h2 className="mb-1 flex items-center justify-between px-2 pt-4 text-xs font-medium text-fg-4">{children}</h2>
);

export function Sidebar({
  isCollapsed = false,
  onToggle,
  onNavigate = () => undefined,
}: {
  isCollapsed?: boolean;
  onToggle?: () => void;
  /** Closes the drawer on small screens. */
  onNavigate?: () => void;
}) {
  const user = useUser();
  const { openPalette, createProject } = useCommands();
  const { prefs: { pinned, viewed } } = usePrefs();
  const projects = useProjects();
  const all = projects.data ?? [];
  const pins = pinned.flatMap((id) => all.find((project) => project.id === id) ?? []);
  const recent = byLastViewed(all, viewed).filter(({ id }) => !pinned.includes(id)).slice(0, RECENT);
  const nav = { isCollapsed, onClick: onNavigate };
  const toggleLabel = isCollapsed ? "Expand sidebar" : "Collapse sidebar";

  return (
    <aside
      aria-label="Sidebar"
      className={cn("flex h-full flex-col bg-depth transition-[width] duration-200 ease-out", isCollapsed ? "w-14" : "w-[260px]")}
    >
      <div className={cn("flex h-14 shrink-0 items-center px-3", isCollapsed ? "justify-center" : "justify-between")}>
        {!isCollapsed && <Logo to="/dashboard" className="px-1" />}
        {onToggle && (
          <Tip label={toggleLabel} side={isCollapsed ? "right" : "bottom"} shortcut={[MOD_KEY, "B"]}>
            <Button look="quiet" size="icon" aria-label={toggleLabel} onClick={onToggle}><PanelLeft className="size-[17px]" /></Button>
          </Tip>
        )}
      </div>

      <nav aria-label="Main" className="flex flex-col gap-0.5 px-2">
        <NavItem Icon={Plus} label="New project" isCollapsed={isCollapsed} onClick={() => { onNavigate(); createProject(); }} />
        <NavItem Icon={Search} label="Search" hint={`${MOD_KEY} K`} isCollapsed={isCollapsed} onClick={() => { onNavigate(); openPalette(); }} />
        <NavItem Icon={House} label="Home" to="/dashboard" {...nav} />
        <NavItem Icon={FolderKanban} label="Projects" to="/projects" {...nav} />
        <NavItem Icon={LayoutTemplate} label="Templates" to="/templates" {...nav} />
      </nav>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {!isCollapsed && (
          <>
            {pins.length > 0 && (
              <>
                <SectionTitle>Pinned</SectionTitle>
                <ul className="flex flex-col gap-0.5">
                  {pins.map((project) => <ProjectItem key={project.id} project={project} isPinned onNavigate={onNavigate} />)}
                </ul>
              </>
            )}
            <SectionTitle>
              Recent projects
              {all.length > RECENT && (
                <Link to="/projects" onClick={onNavigate} className="rounded px-1 font-normal hover:text-fg">View all</Link>
              )}
            </SectionTitle>
            {projects.isPending && <div className="flex flex-col gap-1.5 px-1 pt-1">{[0, 1, 2].map((row) => <Skeleton key={row} className="h-6" />)}</div>}
            {projects.data?.length === 0 && <p className="px-2 py-1 text-[13px] text-fg-4">Your projects will be listed here.</p>}
            <ul className="flex flex-col gap-0.5">
              {recent.map((project) => <ProjectItem key={project.id} project={project} isPinned={false} onNavigate={onNavigate} />)}
            </ul>
          </>
        )}
      </div>

      <div className="p-2">
        <UserMenu
          side={isCollapsed ? "right" : "top"}
          trigger={
            <button
              type="button"
              aria-label="Account"
              className={cn(
                "flex w-full items-center gap-2.5 rounded-xl p-1.5 text-left outline-none transition-colors hover:bg-fg/[0.06] focus-visible:ring-2 focus-visible:ring-accent/50 data-[state=open]:bg-fg/[0.06]",
                isCollapsed && "justify-center",
              )}
            >
              <Avatar name={user.name} email={user.email} size={30} />
              {!isCollapsed && (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-fg-heading">{user.name}</span>
                    <span className="block truncate text-xs text-fg-3">{user.email}</span>
                  </span>
                  <ChevronsUpDown className="size-4 shrink-0 text-fg-4" />
                </>
              )}
            </button>
          }
        />
      </div>
    </aside>
  );
}
