import type { Project } from "@forge/shared";
import {
  ChevronDown,
  Code2,
  Database,
  FolderKanban,
  Globe,
  History,
  House,
  LoaderCircle,
  type LucideIcon,
  Monitor,
  Play,
  Users,
} from "lucide-react";
import { Tabs } from "radix-ui";
import { useNavigate } from "react-router";
import { UserMenu } from "../../app/UserMenu.tsx";
import { LogoMark } from "../../brand/Logo.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { DropdownItem } from "../../components/ui/Dropdown.tsx";
import { ProjectMenu } from "../projects/ProjectMenu.tsx";
import { RoleBadge } from "../projects/RoleBadge.tsx";

const VIEWS: { value: View; label: string; Icon: LucideIcon }[] = [
  { value: "code", label: "Code", Icon: Code2 },
  { value: "preview", label: "Preview", Icon: Monitor },
  { value: "data", label: "Data", Icon: Database },
];
export type View = "code" | "preview" | "data";

/** Within the <Tabs.Root> of the workspace. */
export function TopBar({
  project,
  isGenerating,
  isDeploying,
  onRun,
  onHistory,
  onMembers,
  onPublish,
  onGone,
}: {
  project: Project;
  isGenerating: boolean;
  isDeploying: boolean;
  /** Undefined where it is not on offer. */
  onRun: (() => void) | undefined;
  onHistory: () => void;
  onMembers: () => void;
  onPublish: () => void;
  onGone: () => void;
}) {
  const navigate = useNavigate();
  return (
    <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line px-2.5 max-sm:gap-0.5 max-sm:px-1">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 max-sm:gap-0.5">
        <UserMenu
          side="bottom"
          trigger={
            <Button look="quiet" aria-label="Account" className="gap-1 rounded-lg px-2">
              <LogoMark className="size-[22px]" /><ChevronDown className="size-3.5 text-fg-4" />
            </Button>
          }
          extra={
            <>
              <DropdownItem onSelect={() => { void navigate("/dashboard"); }}><House className="size-4" />Home</DropdownItem>
              <DropdownItem onSelect={() => { void navigate("/projects"); }}><FolderKanban className="size-4" />All projects</DropdownItem>
            </>
          }
        />
        <h1 className="min-w-0 truncate font-medium text-fg-heading">{project.name}</h1>
        <ProjectMenu project={project} align="start" icon={<ChevronDown className="size-3.5" />} onGone={onGone} />
        <span className="max-md:hidden"><RoleBadge role={project.role} /></span>
        {isGenerating && (
          <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-fg/[0.06] px-2.5 py-1 text-xs font-medium text-fg-2 max-xl:hidden">
            <LoaderCircle className="size-3 animate-spin" />Building…
          </span>
        )}
      </div>
      <Tabs.List aria-label="View" className="flex rounded-full bg-fg/[0.06] p-0.5 max-md:hidden">
        {VIEWS.filter(({ value }) => value !== "data" || project.role === "OWNER").map(({ value, label, Icon }) => (
          <Tabs.Trigger
            key={value}
            value={value}
            aria-label={label}
            className="flex h-8 items-center gap-1.5 rounded-full px-3.5 text-fg-3 outline-none transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/50 data-[state=active]:bg-surface data-[state=active]:font-medium data-[state=active]:text-fg-heading data-[state=active]:shadow-surface max-sm:px-2.5"
          >
            <Icon className="size-[15px]" /><span className="max-sm:hidden">{label}</span>
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <div className="flex flex-1 items-center justify-end gap-1.5 max-sm:flex-none max-sm:gap-0">
        <Button look="quiet" size="sm" aria-label="History" className="max-lg:px-2" onClick={onHistory}>
          <History className="size-4" /><span className="max-lg:hidden">History</span>
        </Button>
        <Button size="sm" aria-label="Members" className="max-lg:px-2" onClick={onMembers}>
          <Users className="size-3.5" /><span className="max-lg:hidden">Members</span>
        </Button>
        <Button size="sm" aria-label="Publish" className="max-lg:px-2" onClick={onPublish}>
          <Globe className="size-3.5" /><span className="max-lg:hidden">Publish</span>
        </Button>
        {onRun && (
          <Button look="primary" size="sm" disabled={isDeploying} onClick={onRun} className="max-md:hidden">
            {isDeploying ? <LoaderCircle className="size-3.5 animate-spin" /> : <Play className="size-3 fill-current" />}
            Run preview
          </Button>
        )}
      </div>
    </header>
  );
}
