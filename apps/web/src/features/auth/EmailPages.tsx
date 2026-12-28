import { emailTokenSchema, forgotPasswordSchema, resetPasswordSchema } from "@forge/shared";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { useAuth, useAuthState } from "../../app/services.ts";
import { Button, buttonLook } from "../../components/ui/Button.tsx";
import { Field } from "../../components/ui/Field.tsx";
import { Loading, Notice } from "../../components/ui/Notice.tsx";
import { ignore, messageOf } from "../../lib/http.ts";
import { AuthFrame } from "./AuthFrame.tsx";

const ROUND = "h-11 rounded-full px-4";

function Next({ to, children }: { to: string; children: string }) {
  return <Link to={to} className={buttonLook({ look: "primary", size: "lg" })}>{children}</Link>;
}

/** A form with one field. `onSubmit` resolves to an error for the field, if there is one. */
function OneField({ label, name, type, autoComplete, action, onSubmit }: {
  label: string;
  name: string;
  type: string;
  autoComplete: string;
  action: string;
  onSubmit: (value: string) => Promise<string | undefined>;
}) {
  const [invalid, setInvalid] = useState<string>();
  const [error, setError] = useState<string>();
  const [isPending, setIsPending] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get(name);
    setError(undefined);
    setIsPending(true);
    try {
      setInvalid(await onSubmit(typeof value === "string" ? value : ""));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setIsPending(false);
    }
  };
  return (
    <form noValidate className="flex flex-col gap-4" onSubmit={(event) => { void submit(event); }}>
      <Field label={label} name={name} type={type} autoComplete={autoComplete} error={invalid} inputClassName={ROUND} />
      {error !== undefined && <Notice>{error}</Notice>}
      <Button type="submit" look="primary" size="lg" disabled={isPending}>{action}</Button>
    </form>
  );
}

export function ForgotPasswordPage() {
  const auth = useAuth();
  const [sentTo, setSentTo] = useState<string>();
  if (sentTo !== undefined) {
    return (
      <AuthFrame title="Check your email">
        <p className="mb-6 text-fg-2">
          If there is an account for <strong className="font-medium text-fg-heading">{sentTo}</strong>, we have sent a link to
          choose a new password. It works for an hour.
        </p>
        <Next to="/login">Back to sign in</Next>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame title="Forgot your password?">
      <p className="-mt-5 mb-6 text-fg-3">Enter your email address, and we send you a link to choose a new one.</p>
      <OneField
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        action="Send link"
        onSubmit={async (value) => {
          const { data } = forgotPasswordSchema.safeParse({ email: value });
          if (!data) return "Enter a valid email address";
          await auth.post("forgot-password", data);
          setSentTo(data.email);
          return undefined;
        }}
      />
      <p className="mt-5 text-center"><Link to="/login" className="text-fg-3 hover:text-fg">Back to sign in</Link></p>
    </AuthFrame>
  );
}

/** What the link in the email ends with. A browser does not send that part to any server. */
const useToken = () => useLocation().hash.slice(1);

export function ResetPasswordPage() {
  const auth = useAuth();
  const token = useToken();
  const [isDone, setIsDone] = useState(false);
  if (isDone) {
    return (
      <AuthFrame title="Password changed">
        <p className="mb-6 text-fg-2">All devices have been signed out. Sign in with your new password.</p>
        <Next to="/login">Sign in</Next>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame title="Choose a new password">
      <OneField
        label="New password"
        name="password"
        type="password"
        autoComplete="new-password"
        action="Change password"
        onSubmit={async (password) => {
          const { data, error } = resetPasswordSchema.safeParse({ token, password });
          if (error?.issues.some(({ path }) => path[0] === "token")) return "This link is not complete. Open it from the email again.";
          if (!data) return "Use at least 10 characters, and at most 72";
          await auth.post("reset-password", data);
          // This browser may have been signed in too.
          const state = auth.getState();
          if (state.status === "signed-in") await auth.refresh(state.session.accessToken).catch(ignore);
          setIsDone(true);
          return undefined;
        }}
      />
      <p className="mt-5 text-center"><Link to="/forgot-password" className="text-fg-3 hover:text-fg">Send a new link</Link></p>
    </AuthFrame>
  );
}

export function VerifyEmailPage() {
  const auth = useAuth();
  const { status } = useAuthState();
  const token = useToken();
  const [result, setResult] = useState<{ error?: string }>();
  const hasAsked = useRef(false);
  useEffect(() => {
    if (hasAsked.current) return; // the link works once
    hasAsked.current = true;
    const confirm = async () => {
      if (!emailTokenSchema.safeParse({ token }).success) {
        setResult({ error: "This link is not complete. Open it from the email again." });
        return;
      }
      try {
        await auth.post("verify-email", { token });
        setResult({});
      } catch (error) {
        setResult({ error: messageOf(error) });
        return;
      }
      const state = auth.getState();
      if (state.status === "signed-in") await auth.refresh(state.session.accessToken).catch(ignore);
    };
    void confirm();
  }, [auth, token]);

  const isSignedIn = status === "signed-in";
  const next: ReactNode = <Next to={isSignedIn ? "/dashboard" : "/login"}>{isSignedIn ? "Go to your projects" : "Sign in"}</Next>;
  if (!result) return <AuthFrame title="Confirming your address"><Loading label="One moment" /></AuthFrame>;
  if (result.error !== undefined) {
    return (
      <AuthFrame title="This did not work">
        <Notice className="mb-3">{result.error}</Notice>
        <p className="mb-6 text-fg-3">Links work once. If you have used it before, your address is already confirmed. You can ask for a new link when you are signed in.</p>
        {next}
      </AuthFrame>
    );
  }
  return (
    <AuthFrame title="Email confirmed">
      <p className="mb-6 text-fg-2">Thank you. You can use everything now.</p>
      {next}
    </AuthFrame>
  );
}
