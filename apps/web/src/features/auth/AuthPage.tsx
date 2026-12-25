import { loginSchema, signupSchema } from "@forge/shared";
import { type FormEvent, useState } from "react";
import { Link, useLocation } from "react-router";
import { useAuth } from "../../app/services.ts";
import { Logo } from "../../brand/Logo.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Field } from "../../components/ui/Field.tsx";
import { Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";

const HINTS = {
  name: "Enter a name of up to 50 characters",
  email: "Enter a valid email address",
  password: "Use at least 10 characters, and at most 72",
};
type FieldName = keyof typeof HINTS;

export function AuthPage({ mode }: { mode: "login" | "signup" }) {
  const auth = useAuth();
  const { state } = useLocation() as { state: unknown };
  const [invalid, setInvalid] = useState<ReadonlySet<unknown>>(new Set());
  const [error, setError] = useState<string>();
  const [isPending, setIsPending] = useState(false);
  const isLogin = mode === "login";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const login = isLogin ? loginSchema.safeParse(values) : undefined;
    const signup = isLogin ? undefined : signupSchema.safeParse(values);
    setInvalid(new Set((login ?? signup)?.error?.issues.map(({ path }) => path[0])));
    setError(undefined);
    setIsPending(true);
    try {
      if (login?.success) await auth.login(login.data);
      if (signup?.success) await auth.signup(signup.data);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setIsPending(false);
    }
  };

  const field = (name: FieldName, label: string, type: string, autoComplete: string) => {
    const hint = isLogin && name === "password" ? "Enter your password" : HINTS[name];
    const problem = invalid.has(name) ? hint : undefined;
    return <Field name={name} label={label} type={type} autoComplete={autoComplete} error={problem} />;
  };

  return (
    <main className="flex min-h-full items-center justify-center p-5">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-lg"><Logo /></div>
        <h1 className="text-2xl font-semibold tracking-tight">{isLogin ? "Sign in" : "Create an account"}</h1>
        <form noValidate className="mt-6 flex flex-col gap-4" onSubmit={(event) => { void submit(event); }}>
          {!isLogin && field("name", "Name", "text", "name")}
          {field("email", "Email", "email", "email")}
          {field("password", "Password", "password", isLogin ? "current-password" : "new-password")}
          {error !== undefined && <Notice>{error}</Notice>}
          <Button type="submit" look="primary" className="h-10" disabled={isPending}>
            {isLogin ? "Sign in" : "Create account"}
          </Button>
        </form>
        <p className="mt-6 text-ink-700">
          {isLogin ? "New here? " : "Have an account? "}
          <Link
            to={isLogin ? "/signup" : "/login"}
            state={state}
            className="font-medium text-brand-600 hover:underline"
          >
            {isLogin ? "Create an account" : "Sign in"}
          </Link>
        </p>
      </div>
    </main>
  );
}
