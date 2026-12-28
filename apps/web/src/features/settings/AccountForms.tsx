import { changeEmailSchema, changePasswordSchema, deleteAccountSchema, updateAccountSchema } from "@forge/shared";
import { useMutation } from "@tanstack/react-query";
import { MonitorX, Trash2 } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { toast } from "sonner";
import { useApi, useAuth, useUser } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { Field } from "../../components/ui/Field.tsx";
import { Notice } from "../../components/ui/Notice.tsx";
import type { RequestOptions } from "../../lib/api.ts";
import { ignore, messageOf } from "../../lib/http.ts";

/** A request about the account. The session then tells every tab what is new. */
function useAccountRequest() {
  const api = useApi();
  const auth = useAuth();
  return async (path: string, options: RequestOptions) => {
    await api.request(`/api/auth/account${path}`, options);
    const state = auth.getState();
    if (state.status === "signed-in") await auth.refresh(state.session.accessToken).catch(ignore);
  };
}

const valuesOf = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget));
};

function Form({ action, look = "outline", error, isPending, onSubmit, children }: {
  action: string;
  look?: "outline" | "danger";
  error: Error | null;
  isPending: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
}) {
  return (
    <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
      {children}
      {error && <Notice>{messageOf(error)}</Notice>}
      <Button type="submit" look={look} className="self-start" disabled={isPending}>{action}</Button>
    </form>
  );
}

export function NameForm() {
  const { name } = useUser();
  const request = useAccountRequest();
  const [invalid, setInvalid] = useState(false);
  const save = useMutation({
    mutationFn: (body: object) => request("", { method: "PATCH", body }),
    onSuccess: () => { toast.success("Name saved"); },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    const { data } = updateAccountSchema.safeParse(valuesOf(event));
    setInvalid(!data);
    if (data) save.mutate(data);
  };
  return (
    <Form action="Save name" error={save.error} isPending={save.isPending} onSubmit={submit}>
      <Field label="Name" name="name" autoComplete="name" defaultValue={name} error={invalid ? "Enter a name of up to 50 characters" : undefined} />
    </Form>
  );
}

export function EmailForm() {
  const user = useUser();
  const request = useAccountRequest();
  const [invalid, setInvalid] = useState<ReadonlySet<unknown>>(new Set());
  const [sentTo, setSentTo] = useState<string>();
  const change = useMutation({
    mutationFn: (body: { email: string; password: string }) => request("/email", { method: "POST", body }),
    onSuccess: (_answer, { email }) => { setSentTo(email); },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    const { data, error } = changeEmailSchema.safeParse(valuesOf(event));
    setInvalid(new Set(error?.issues.map(({ path }) => path[0])));
    if (data) change.mutate(data);
  };
  if (sentTo !== undefined) {
    return <Notice tone="info">We sent a link to {sentTo}. Until you open it, your address stays {user.email}.</Notice>;
  }
  return (
    <Form action="Change email" error={change.error} isPending={change.isPending} onSubmit={submit}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="New email address" name="email" type="email" autoComplete="email" placeholder={user.email} error={invalid.has("email") ? "Enter a valid email address" : undefined} />
        <Field label="Your password" name="password" type="password" autoComplete="current-password" error={invalid.has("password") ? "Enter your password" : undefined} />
      </div>
    </Form>
  );
}

export function PasswordForm() {
  const request = useAccountRequest();
  const [invalid, setInvalid] = useState<ReadonlySet<unknown>>(new Set());
  const [round, setRound] = useState(0);
  const change = useMutation({
    mutationFn: (body: object) => request("/password", { method: "POST", body }),
    onSuccess: () => {
      toast.success("Password changed");
      setRound((before) => before + 1); // empties the fields
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    const { data, error } = changePasswordSchema.safeParse(valuesOf(event));
    setInvalid(new Set(error?.issues.map(({ path }) => path[0])));
    if (data) change.mutate(data);
  };
  return (
    <Form key={round} action="Change password" error={change.error} isPending={change.isPending} onSubmit={submit}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Current password" name="currentPassword" type="password" autoComplete="current-password" error={invalid.has("currentPassword") ? "Enter your password" : undefined} />
        <Field label="New password" name="newPassword" type="password" autoComplete="new-password" error={invalid.has("newPassword") ? "Use at least 10 characters, and at most 72" : undefined} />
      </div>
    </Form>
  );
}

export function SignOutOthers() {
  const request = useAccountRequest();
  const signOut = useMutation({
    mutationFn: () => request("/sign-out-others", { method: "POST" }),
    onSuccess: () => { toast.success("Your other devices are signed out", { description: "It can take up to 15 minutes until they notice." }); },
    onError: (error) => { toast.error(messageOf(error)); },
  });
  return (
    <Button disabled={signOut.isPending} onClick={() => { signOut.mutate(); }}>
      <MonitorX className="size-4" />Sign out other devices
    </Button>
  );
}

export function DeleteAccount() {
  const request = useAccountRequest();
  const [isOpen, setIsOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const remove = useMutation({ mutationFn: (body: object) => request("", { method: "DELETE", body }) });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    const { data } = deleteAccountSchema.safeParse(valuesOf(event));
    setInvalid(!data);
    if (data) remove.mutate(data);
  };
  return (
    <>
      <Button onClick={() => { setIsOpen(true); }} className="text-danger-fg"><Trash2 className="size-4" />Delete account…</Button>
      {isOpen && (
        <Dialog title="Delete your account?" onClose={() => { setIsOpen(false); }}>
          <p className="mb-4 text-fg-2">
            This also deletes every project that only you own: its files and history, the published app, and all data and
            accounts of the people who use it. Projects with another owner stay. This cannot be undone.
          </p>
          <Form action="Delete my account" look="danger" error={remove.error} isPending={remove.isPending} onSubmit={submit}>
            <Field label="Your password" name="password" type="password" autoComplete="current-password" error={invalid ? "Enter your password" : undefined} />
          </Form>
        </Dialog>
      )}
    </>
  );
}
