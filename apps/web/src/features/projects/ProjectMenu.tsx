import type { Project } from "@forge/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, Ellipsis, ExternalLink, Link2, Pencil, Pin, PinOff, Trash2, Users } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { usePin } from "../../app/prefs.tsx";
import { useApi } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Confirm } from "../../components/ui/Dialog.tsx";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownSeparator,
  DropdownTrigger,
} from "../../components/ui/Dropdown.tsx";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";
import { MembersDialog } from "../members/MembersDialog.tsx";
import { useDownload } from "./download.ts";
import { copyProjectLink } from "./link.ts";
import { ProjectNameDialog } from "./ProjectNameDialog.tsx";

/** What the user's role allows with the project itself. */
export function ProjectMenu({
  project,
  hasMembers = false,
  align = "end",
  icon = <Ellipsis className="size-4" />,
  onGone,
}: {
  project: Project;
  hasMembers?: boolean;
  align?: "start" | "end";
  icon?: ReactNode;
  /** Called once the project is deleted, or the user has left it. */
  onGone?: () => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { isPinned, togglePin } = usePin(project.id);
  const [open, setOpen] = useState<"rename" | "members" | "delete">();
  const close = () => { setOpen(undefined); };
  const download = useDownload(project.id);
  const remove = useMutation({
    mutationFn: () => api.request(`/api/projects/${project.id}`, { method: "DELETE" }),
    onSuccess: async () => {
      toast.success(`Deleted “${project.name}”`);
      onGone?.();
      await queryClient.invalidateQueries({ queryKey: keys.projects });
    },
  });
  const isOwner = project.role === "OWNER";
  const PinIcon = isPinned ? PinOff : Pin;
  return (
    <>
      <Dropdown>
        <DropdownTrigger asChild>
          <Button look="quiet" size="icon-sm" className="rounded-lg text-fg-3" aria-label={`Actions for ${project.name}`}>
            {icon}
          </Button>
        </DropdownTrigger>
        <DropdownContent align={align} className="w-52">
          <DropdownItem asChild>
            <a href={`/projects/${project.id}`} target="_blank" rel="noreferrer">
              <ExternalLink className="size-4" />Open in new tab
            </a>
          </DropdownItem>
          <DropdownItem onSelect={togglePin}><PinIcon className="size-4" />{isPinned ? "Unpin" : "Pin"}</DropdownItem>
          <DropdownItem onSelect={() => { void copyProjectLink(project.id); }}><Link2 className="size-4" />Copy link</DropdownItem>
          <DropdownItem onSelect={() => { void download(); }}><Download className="size-4" />Download code</DropdownItem>
          {hasMembers && (
            <DropdownItem onSelect={() => { setOpen("members"); }}><Users className="size-4" />Members</DropdownItem>
          )}
          {isOwner && (
            <>
              <DropdownSeparator />
              <DropdownItem onSelect={() => { setOpen("rename"); }}><Pencil className="size-4" />Rename</DropdownItem>
              <DropdownItem isDanger onSelect={() => { setOpen("delete"); }}><Trash2 className="size-4" />Delete</DropdownItem>
            </>
          )}
        </DropdownContent>
      </Dropdown>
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
          Its files, history and conversation are deleted for every member. If the app is published, it goes offline, and everything that people have entered in it is deleted too. This cannot be undone.
        </Confirm>
      )}
    </>
  );
}
