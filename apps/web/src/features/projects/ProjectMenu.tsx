import type { Project } from "@forge/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { useState } from "react";
import { useApi } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Confirm } from "../../components/ui/Dialog.tsx";
import { Menu, type MenuItem } from "../../components/ui/Menu.tsx";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";
import { MembersDialog } from "../members/MembersDialog.tsx";
import { ProjectNameDialog } from "./ProjectNameDialog.tsx";

/** What the user's role allows with the project itself. Nothing at all shows no menu. */
export function ProjectMenu({
  project,
  hasMembers = false,
  onGone,
}: {
  project: Project;
  hasMembers?: boolean;
  /** Called once the project is deleted, or the user has left it. */
  onGone?: () => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<"rename" | "members" | "delete">();
  const close = () => { setOpen(undefined); };
  const remove = useMutation({
    mutationFn: () => api.request(`/api/projects/${project.id}`, { method: "DELETE" }),
    onSuccess: async () => {
      onGone?.();
      await queryClient.invalidateQueries({ queryKey: keys.projects });
    },
  });
  const isOwner = project.role === "OWNER";
  const items: MenuItem[] = [
    ...(isOwner ? [{ label: "Rename", onSelect: () => { setOpen("rename"); } }] : []),
    ...(hasMembers ? [{ label: "Members", onSelect: () => { setOpen("members"); } }] : []),
    ...(isOwner ? [{ label: "Delete", onSelect: () => { setOpen("delete"); }, isDanger: true }] : []),
  ];
  if (items.length === 0) return null;
  return (
    <>
      <Menu
        trigger={
          <Button look="quiet" className="px-2" aria-label={`Actions for ${project.name}`}>
            <Ellipsis className="size-4" />
          </Button>
        }
        items={items}
      />
      {open === "rename" && (
        <ProjectNameDialog title="Rename project" action="Rename" project={project} onClose={close} onDone={close} />
      )}
      {open === "members" && <MembersDialog project={project} onClose={close} onLeft={onGone} />}
      {open === "delete" && (
        <Confirm
          title={`Delete ${project.name}?`}
          action="Delete project"
          error={remove.error ? messageOf(remove.error) : undefined}
          isPending={remove.isPending}
          onConfirm={() => { remove.mutate(); }}
          onClose={close}
        >
          Its files, history and conversation are deleted for every member. This cannot be undone.
        </Confirm>
      )}
    </>
  );
}
