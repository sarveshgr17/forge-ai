import type { Project } from "@forge/shared";
import { Pin } from "lucide-react";
import { Link } from "react-router";
import { usePin } from "../../app/prefs.tsx";
import { Skeleton } from "../../components/ui/Skeleton.tsx";
import { timeAgo } from "../../lib/time.ts";
import { ProjectMenu } from "./ProjectMenu.tsx";
import { ProjectThumb } from "./ProjectThumb.tsx";
import { RoleBadge } from "./RoleBadge.tsx";

/** Covers the whole card. What can be clicked besides lies on top of it. */
const LINK =
  "block truncate font-medium text-fg-heading outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-accent/60";
/** Until the pointer or the focus is there. A touch screen has no pointer that could be. */
const ON_HOVER =
  "opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 has-data-[state=open]:opacity-100 pointer-coarse:opacity-100";

function ProjectCard({ project }: { project: Project }) {
  const { isPinned } = usePin(project.id);
  return (
    <li className="group relative animate-fade-in rounded-2xl border border-line bg-surface shadow-surface transition-[border-color,box-shadow,translate] duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-float">
      <ProjectThumb id={project.id} className="aspect-[16/10] rounded-t-[15px] border-x-0 border-t-0" />
      <div className="flex items-center gap-2 p-3.5">
        <div className="min-w-0 flex-1">
          <Link to={`/projects/${project.id}`} className={`${LINK} after:rounded-2xl`}>{project.name}</Link>
          <p className="mt-0.5 truncate text-xs text-fg-3">Edited {timeAgo(project.updatedAt)}</p>
        </div>
        <RoleBadge role={project.role} />
      </div>
      {isPinned && (
        <span className="pointer-events-none absolute top-2.5 left-2.5 grid size-6 place-items-center rounded-full bg-surface/90 text-fg-2 shadow-surface">
          <Pin className="size-3" />
        </span>
      )}
      <div className={`absolute top-2.5 right-2.5 rounded-lg bg-surface/90 shadow-surface ${ON_HOVER}`}>
        <ProjectMenu project={project} hasMembers />
      </div>
    </li>
  );
}

function ProjectRow({ project }: { project: Project }) {
  const { isPinned } = usePin(project.id);
  return (
    <li className="group relative flex items-center gap-3 rounded-xl p-2 transition-colors hover:bg-fg/[0.04]">
      <ProjectThumb id={project.id} className="h-12 w-19 shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1">
        <Link to={`/projects/${project.id}`} className={`${LINK} after:rounded-xl`}>{project.name}</Link>
        <p className="truncate text-xs text-fg-3">Edited {timeAgo(project.updatedAt)}</p>
      </div>
      {isPinned && <Pin className="size-3.5 shrink-0 text-fg-3" />}
      <RoleBadge role={project.role} />
      <div className={`relative ${ON_HOVER}`}><ProjectMenu project={project} hasMembers /></div>
    </li>
  );
}

const GRID = "grid gap-5 sm:grid-cols-2 lg:grid-cols-3";

export function ProjectGrid({ projects }: { projects: Project[] }) {
  return <ul className={GRID}>{projects.map((project) => <ProjectCard key={project.id} project={project} />)}</ul>;
}

export function ProjectList({ projects }: { projects: Project[] }) {
  return (
    <ul className="rounded-2xl border border-line bg-surface p-1">
      {projects.map((project) => <ProjectRow key={project.id} project={project} />)}
    </ul>
  );
}

export function ProjectSkeletons() {
  return (
    <div role="status" aria-label="Loading your projects" className={GRID}>
      {[0, 1, 2].map((card) => (
        <div key={card}>
          <Skeleton className="aspect-[16/10] rounded-2xl" />
          <Skeleton className="mt-3 h-4 w-2/3" />
          <Skeleton className="mt-2 h-3 w-1/3" />
        </div>
      ))}
    </div>
  );
}

export function NoProjects({ title, children }: { title: string; children: string }) {
  return (
    <div className="rounded-2xl border border-dashed border-line-strong px-6 py-16 text-center">
      <p className="font-medium text-fg-heading">{title}</p>
      <p className="mx-auto mt-1 max-w-sm text-fg-3">{children}</p>
    </div>
  );
}
