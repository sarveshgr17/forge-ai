import { loginSchema, signupSchema } from "@forge/shared";
import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { Link, useLocation } from "react-router";
import { useAuth } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Field } from "../../components/ui/Field.tsx";
import { Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { AuthFrame } from "./AuthFrame.tsx";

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
  const [isPasswordShown, setIsPasswordShown] = useState(false);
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

  const field = (name: FieldName, label: string, type: string, autoComplete: string, end?: ReactNode) => {
    const hint = isLogin && name === "password" ? "Enter your password" : HINTS[name];
    return (
      <Field
        name={name}
        label={label}
        type={type}
        autoComplete={autoComplete}
        error={invalid.has(name) ? hint : undefined}
        inputClassName={end === undefined ? "h-11 rounded-full px-4" : "h-11 rounded-full pr-11 pl-4"}
        end={end}
      />
    );
  };
  const EyeIcon = isPasswordShown ? EyeOff : Eye;
  const reveal = (
    <Button
      look="quiet"
      size="icon"
      className="absolute top-1/2 right-1.5 -translate-y-1/2 text-fg-3"
      aria-label={isPasswordShown ? "Hide password" : "Show password"}
      onClick={() => { setIsPasswordShown(!isPasswordShown); }}
    >
      <EyeIcon className="size-4" />
    </Button>
  );

  return (
    <AuthFrame title={isLogin ? "Sign in" : "Create your account"}>
          <form noValidate className="flex flex-col gap-4" onSubmit={(event) => { void submit(event); }}>
            {!isLogin && field("name", "Name", "text", "name")}
            {field("email", "Email", "email", "email")}
            {field(
              "password",
              "Password",
              isPasswordShown ? "text" : "password",
              isLogin ? "current-password" : "new-password",
              reveal,
            )}
            {isLogin && (
              <Link to="/forgot-password" className="-mt-1 w-fit text-fg-3 underline-offset-2 hover:text-fg hover:underline">
                Forgot password?
              </Link>
            )}
            {error !== undefined && <Notice>{error}</Notice>}
            <Button type="submit" look="primary" size="lg" disabled={isPending}>
              {isPending && <LoaderCircle className="size-4 animate-spin" />}
              {isLogin ? "Sign in" : "Create account"}
            </Button>
          </form>
          <p className="mt-5 text-center text-fg-3">
            {isLogin ? "New here? " : "Already have an account? "}
            <Link
              to={isLogin ? "/signup" : "/login"}
              state={state}
              className="font-medium text-fg-heading underline underline-offset-2"
            >
              {isLogin ? "Create an account" : "Sign in"}
            </Link>
          </p>
    </AuthFrame>
  );
}
