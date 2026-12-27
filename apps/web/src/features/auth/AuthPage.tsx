import { loginSchema, signupSchema } from "@forge/shared";
import { ArrowUp, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { Link, useLocation } from "react-router";
import { useAuth } from "../../app/services.ts";
import { ThemeToggle } from "../../app/ThemeToggle.tsx";
import { BRAND } from "../../brand/brand.ts";
import { HeroArt } from "../../brand/HeroArt.tsx";
import { LogoMark } from "../../brand/Logo.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Field } from "../../components/ui/Field.tsx";
import { Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { useTypewriter } from "../../lib/useTypewriter.ts";

const HINTS = {
  name: "Enter a name of up to 50 characters",
  email: "Enter a valid email address",
  password: "Use at least 10 characters, and at most 72",
};
type FieldName = keyof typeof HINTS;

const EXAMPLES = [
  `Ask ${BRAND} to build your landing page.`,
  `Ask ${BRAND} to make a habit tracker.`,
  `Ask ${BRAND} to design a dashboard.`,
];

/** A picture of a prompt box, beside the form on large screens. */
function Art() {
  const text = useTypewriter(EXAMPLES, true);
  return (
    <div aria-hidden="true" className="relative m-2 ml-0 hidden overflow-hidden rounded-[28px] lg:block">
      <HeroArt />
      <div className="relative grid h-full place-items-center px-10">
        <div className="flex w-full max-w-[450px] items-center gap-3 rounded-2xl bg-surface/85 py-3.5 pr-3.5 pl-4 text-[15px] shadow-prompt backdrop-blur">
          <span className="min-h-6 flex-1">
            {text}
            <span className="ml-px inline-block h-[18px] w-px translate-y-[3px] animate-caret bg-accent" />
          </span>
          <span className="grid size-10 place-items-center rounded-full bg-inverse text-fg-inverse">
            <ArrowUp className="size-[18px]" strokeWidth={2.4} />
          </span>
        </div>
      </div>
    </div>
  );
}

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
    <div className="grid min-h-svh bg-paper lg:grid-cols-2">
      <div className="flex flex-col px-6 py-8 sm:px-12">
        <div className="flex justify-end"><ThemeToggle /></div>
        <main className="mx-auto flex w-full max-w-[350px] flex-1 flex-col justify-center pb-16">
          <Link to="/" aria-label={`${BRAND} home`} className="mb-10 w-fit transition-opacity hover:opacity-80">
            <LogoMark className="size-13" />
          </Link>
          <h1 className="display mb-8 text-[28px]">{isLogin ? "Sign in" : "Create your account"}</h1>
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
        </main>
      </div>
      <Art />
    </div>
  );
}
