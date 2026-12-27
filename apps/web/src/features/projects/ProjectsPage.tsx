import type { Project } from "@forge/shared";
import { LayoutGrid, List, Plus } from "lucide-react";
import { useState } from "react";
import { useCommands } from "../../app/Commands.tsx";
import { usePrefs } from "../../app/prefs.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { SearchField } from "../../components/ui/Field.tsx";
import { MenuSelect } from "../../components/ui/MenuSelect.tsx";
import { Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { NoProjects, ProjectGrid, ProjectList, ProjectSkeletons } from "./ProjectCard.tsx";
import { byDate, useProjects } from "./queries.ts";

const FILTERS = { all: "All projects", mine: "Owned by me", shared: "Shared with me", pinned: "Pinned" };
const SORTS = { edited: "Last edited", created: "Newest", name: "Name" };
const COMPARE: Record<keyof typeof SORTS, (a: Project, b: Project) => number> = {
  edited: byDate("updatedAt"),
  created: byDate("createdAt"),
  name: (a, b) => a.name.localeCompare(b.name),
};
const VIEWS = [{ isList: false, label: "Grid view", Icon: LayoutGrid }, { isList: true, label: "List view", Icon: List }];

export function ProjectsPage() {
  const { createProject } = useCommands();
  const { prefs: { pinned, isProjectList }, update } = usePrefs();
  const projects = useProjects();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<keyof typeof FILTERS>("all");
  const [sort, setSort] = useState<keyof typeof SORTS>("edited");

  const isIn: Record<typeof filter, (project: Project) => boolean> = {
    all: () => true,
    mine: ({ role }) => role === "OWNER",
    shared: ({ role }) => role !== "OWNER",
    pinned: ({ id }) => pinned.includes(id),
  };
  const query = search.trim().toLowerCase();
  const shown = projects.data
    ?.filter((project) => isIn[filter](project) && project.name.toLowerCase().includes(query))
    .sort(COMPARE[sort]);
  const Projects = isProjectList ? ProjectList : ProjectGrid;

  let content = <ProjectSkeletons />;
  if (shown) {
    if (shown.length > 0) content = <Projects projects={shown} />;
    else if (projects.data?.length === 0) {
      content = <NoProjects title="No projects yet">Create one, then describe the app you want.</NoProjects>;
    } else content = <NoProjects title="No projects match">Try a different search or filter.</NoProjects>;
  } else if (projects.error) {
    const retry = <Button size="sm" onClick={() => { void projects.refetch(); }}>Try again</Button>;
    content = <Notice actions={retry}>{messageOf(projects.error)}</Notice>;
  }

  return (
    <div className="mx-auto w-full max-w-[1200px] px-5 py-8 sm:px-8 sm:py-10">
      <div className="mb-6 flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-[-0.03em] text-fg-heading">Projects</h1>
        <Button look="primary" size="sm" onClick={createProject}><Plus className="size-4" />New project</Button>
      </div>
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <SearchField label="Search projects" value={search} onChange={setSearch} className="min-w-50 flex-1 sm:max-w-xs" />
        <MenuSelect label="Filter" value={filter} options={FILTERS} onChange={setFilter} />
        <MenuSelect label="Sort by" value={sort} options={SORTS} onChange={setSort} />
        <div role="group" aria-label="View" className="ml-auto flex rounded-full border border-line bg-surface p-0.5">
          {VIEWS.map(({ isList, label, Icon }) => (
            <Button
              key={label}
              look="quiet"
              size="icon-sm"
              className="w-8 aria-pressed:bg-fg/[0.08]"
              aria-label={label}
              aria-pressed={isProjectList === isList}
              onClick={() => { update(() => ({ isProjectList: isList })); }}
            >
              <Icon className="size-4" />
            </Button>
          ))}
        </div>
      </div>
      {content}
    </div>
  );
}
