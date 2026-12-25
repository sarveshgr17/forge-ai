import {
  addMemberSchema,
  type Project,
  type ProjectMember,
  projectMemberSchema,
  type ProjectRole,
  projectRoleSchema,
} from "@forge/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { useApi, useUser } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { CONTROL, Field } from "../../components/ui/Field.tsx";
import { LoadError, Loading, Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";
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
  const roleId = useId();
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
    <form noValidate onSubmit={submit} className="mb-4 flex items-start gap-2">
      <Field
        name="email"
        label="Email"
        type="email"
        className="min-w-0 flex-1"
        error={isInvalid ? "Enter a valid email address" : undefined}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={roleId} className="font-medium text-ink-700">Role</label>
        <select id={roleId} name="role" defaultValue="EDITOR" className={CONTROL}>{ROLE_OPTIONS}</select>
      </div>
      <Button type="submit" look="primary" className="mt-[1.625rem] h-9" disabled={isPending}>Add</Button>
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
    onSuccess: async () => {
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
    <li key={userId} className="flex items-center gap-2 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{name}{userId === user.id && " (you)"}</p>
        <p className="truncate text-ink-500">{email}</p>
      </div>
      {isOwner ? (
        <>
          <select
            aria-label={`Role of ${name}`}
            className={CONTROL}
            value={role}
            disabled={change.isPending}
            onChange={(event) => {
              change.mutate({ type: "role", userId, role: projectRoleSchema.parse(event.target.value) });
            }}
          >
            {ROLE_OPTIONS}
          </select>
          {userId !== user.id && (
            <Button
              look="quiet"
              className="px-2"
              aria-label={`Remove ${name}`}
              disabled={change.isPending}
              onClick={() => { change.mutate({ type: "remove", userId }); }}
            >
              <X className="size-4" />
            </Button>
          )}
        </>
      ) : (
        <RoleBadge role={role} />
      )}
    </li>
  );

  return (
    <Dialog title="Members" onClose={onClose}>
      {isOwner && (
        <AddMember
          isPending={change.isPending}
          onAdd={(email, role) => change.mutateAsync({ type: "add", email, role })}
        />
      )}
      {error && <Notice className="mb-3">{messageOf(error)}</Notice>}
      {members.data ? (
        <ul className="divide-y divide-line">{members.data.map(row)}</ul>
      ) : members.error ? (
        <LoadError message={messageOf(members.error)} onRetry={() => { void members.refetch(); }} />
      ) : (
        <Loading />
      )}
      <div className="mt-4 flex justify-end">
        <Button disabled={leave.isPending} onClick={() => { leave.mutate(); }}>Leave project</Button>
      </div>
    </Dialog>
  );
}
