import { type Project, projectSchema } from "@forge/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useApi } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { LoadError, Loading } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";
import { ProjectMenu } from "./ProjectMenu.tsx";
import { ProjectNameDialog } from "./ProjectNameDialog.tsx";
import { RoleBadge } from "./RoleBadge.tsx";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function ProjectList({ projects }: { projects: Project[] }) {
  if (projects.length === 0) {
    return (
      <div className="mt-8 rounded-xl border border-dashed border-line px-6 py-14 text-center">
        <p className="font-medium">No projects yet</p>
        <p className="mt-1 text-ink-500">Create one, then describe the app you want.</p>
      </div>
    );
  }
  return (
    <ul className="mt-6 divide-y divide-line rounded-xl border border-line bg-white">
      {projects.map((project) => (
        <li key={project.id} className="relative flex items-center gap-3 px-5 py-4 first:rounded-t-xl last:rounded-b-xl hover:bg-brand-50">
          <div className="min-w-0 flex-1">
            {/* The link covers the row; the menu lies on top of it. */}
            <Link to={`/projects/${project.id}`} className="block truncate font-medium after:absolute after:inset-0">
              {project.name}
            </Link>
            <p className="mt-0.5 text-ink-500">Changed {dateFormat.format(new Date(project.updatedAt))}</p>
          </div>
          <RoleBadge role={project.role} />
          <div className="relative"><ProjectMenu project={project} hasMembers /></div>
        </li>
      ))}
    </ul>
  );
}

export function ProjectsPage() {
  const api = useApi();
  const navigate = useNavigate();
  const [isCreating, setIsCreating] = useState(false);
  const projects = useQuery({
    queryKey: keys.projects,
    queryFn: ({ signal }) => api.json("/api/projects", projectSchema.array(), { signal }),
  });

  return (
    <>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
        <Button look="primary" onClick={() => { setIsCreating(true); }}>New project</Button>
      </div>
      {projects.data ? (
        <ProjectList projects={projects.data} />
      ) : projects.error ? (
        <LoadError message={messageOf(projects.error)} onRetry={() => { void projects.refetch(); }} />
      ) : (
        <Loading />
      )}
      {isCreating && (
        <ProjectNameDialog
          title="New project"
          action="Create"
          onClose={() => { setIsCreating(false); }}
          onDone={(project) => { void navigate(`/projects/${project.id}`); }}
        />
      )}
    </>
  );
}
