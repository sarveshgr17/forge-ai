import {
  addMemberSchema,
  type Project,
  type ProjectMember,
  projectMemberSchema,
  type ProjectRole,
  projectRoleSchema,
} from "@forge/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, UserMinus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useApi, useUser } from "../../app/services.ts";
import { Avatar } from "../../components/ui/Avatar.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { Field, Select } from "../../components/ui/Field.tsx";
import { LoadError, Notice } from "../../components/ui/Notice.tsx";
import { Skeleton } from "../../components/ui/Skeleton.tsx";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";
import { copyProjectLink } from "../projects/link.ts";
import { ROLE_NAMES, RoleBadge } from "../projects/RoleBadge.tsx";

export function useMembers(projectId: string) {
  const api = useApi();
  return useQuery({
    queryKey: keys.members(projectId),
    queryFn: ({ signal }) =>
      api.json(`/api/projects/${projectId}/members`, projectMemberSchema.array(), { signal }),
  });
}

const ROLE_OPTIONS = projectRoleSchema.options.map((role) => (
  <option key={role} value={role}>{ROLE_NAMES[role]}</option>
));

type Change =
  | { type: "add"; email: string; role: ProjectRole }
  | { type: "role"; userId: string; role: ProjectRole }
  | { type: "remove"; userId: string };

function AddMember({ isPending, onAdd }: { isPending: boolean; onAdd: (email: string, role: ProjectRole) => Promise<unknown> }) {
  const [isInvalid, setIsInvalid] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const input = addMemberSchema.safeParse(Object.fromEntries(new FormData(form)));
    setIsInvalid(!input.success);
    if (input.success) {
      onAdd(input.data.email, input.data.role).then(() => { form.reset(); }, () => undefined); // shown below
    }
  };
  return (
    <form noValidate onSubmit={submit} className="mb-4 flex flex-wrap items-start gap-2">
      <Field
        name="email"
        label="Email"
        isLabelHidden
        type="email"
        placeholder="Add someone by email"
        autoComplete="off"
        className="min-w-44 flex-1"
        inputClassName="rounded-full px-4"
        error={isInvalid ? "Enter a valid email address" : undefined}
      />
      <Select name="role" aria-label="Role" defaultValue="EDITOR">{ROLE_OPTIONS}</Select>
      <Button type="submit" look="primary" className="h-10" disabled={isPending}>Add</Button>
    </form>
  );
}

export function MembersDialog({
  project,
  onClose,
  onLeft,
}: {
  project: Project;
  onClose: () => void;
  onLeft?: (() => void) | undefined;
}) {
  const api = useApi();
  const user = useUser();
  const queryClient = useQueryClient();
  const members = useMembers(project.id);
  const isOwner = project.role === "OWNER";
  const url = `/api/projects/${project.id}/members`;

  const change = useMutation({
    mutationFn: (input: Change) => {
      if (input.type === "add") {
        const { email, role } = input;
        return api.request(url, { method: "POST", body: { email, role } });
      }
      if (input.type === "role") {
        return api.request(`${url}/${input.userId}`, { method: "PATCH", body: { role: input.role } });
      }
      return api.request(`${url}/${input.userId}`, { method: "DELETE" });
    },
    onSuccess: async (_, input) => {
      if (input.type === "add") toast.success(`Added ${input.email}`);
      // An owner can also have changed their own role.
      await Promise.all(
        [keys.members(project.id), keys.project(project.id), keys.projects].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
  const leave = useMutation({
    mutationFn: () => api.request(`${url}/me`, { method: "DELETE" }),
    onSuccess: async () => {
      onClose();
      onLeft?.();
      await queryClient.invalidateQueries({ queryKey: keys.projects });
    },
  });
  const error = change.error ?? leave.error;

  const row = ({ userId, name, email, role }: ProjectMember) => (
    <li key={userId} className="flex items-center gap-3 rounded-xl px-2 py-2">
      <Avatar name={name} email={email} size={32} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-fg-heading">{name}{userId === user.id && " (you)"}</p>
        <p className="truncate text-xs text-fg-3">{email}</p>
      </div>
      {isOwner ? (
        <>
          <Select
            aria-label={`Role of ${name}`}
            className="h-8 border-transparent bg-transparent hover:bg-fg/[0.06]"
            value={role}
            disabled={change.isPending}
            onChange={(event) => {
              change.mutate({ type: "role", userId, role: projectRoleSchema.parse(event.target.value) });
            }}
          >
            {ROLE_OPTIONS}
          </Select>
          {userId === user.id ? <span className="size-8" /> : (
            <Button
              look="quiet"
              size="icon"
              aria-label={`Remove ${name}`}
              disabled={change.isPending}
              onClick={() => { change.mutate({ type: "remove", userId }); }}
            >
              <UserMinus className="size-4" />
            </Button>
          )}
        </>
      ) : (
        <RoleBadge role={role} />
      )}
    </li>
  );

  return (
    <Dialog
      title="Members"
      description={
        isOwner
          ? `Who can open “${project.name}”. People need an account before you can add them.`
          : `Who can open “${project.name}”.`
      }
      className="max-w-lg"
      onClose={onClose}
    >
      {isOwner && (
        <AddMember
          isPending={change.isPending}
          onAdd={(email, role) => change.mutateAsync({ type: "add", email, role })}
        />
      )}
      {error && <Notice className="mb-3">{messageOf(error)}</Notice>}
      {members.data ? (
        <ul className="-mx-2 max-h-[300px] overflow-y-auto">{members.data.map(row)}</ul>
      ) : members.error ? (
        <LoadError message={messageOf(members.error)} onRetry={() => { void members.refetch(); }} />
      ) : (
        <div role="status" aria-label="Loading" className="flex flex-col gap-3">
          {[0, 1].map((line) => <Skeleton key={line} className="h-10" />)}
        </div>
      )}
      <div className="mt-5 flex items-center justify-between border-t border-line pt-4">
        <Button size="sm" onClick={() => { void copyProjectLink(project.id); }}><Link2 className="size-3.5" />Copy link</Button>
        <Button look="quiet" size="sm" disabled={leave.isPending} onClick={() => { leave.mutate(); }}>Leave project</Button>
      </div>
    </Dialog>
  );
}
