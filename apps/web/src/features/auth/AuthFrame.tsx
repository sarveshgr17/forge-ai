import { ArrowUp } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { ThemeToggle } from "../../app/ThemeToggle.tsx";
import { BRAND } from "../../brand/brand.ts";
import { HeroArt } from "../../brand/HeroArt.tsx";
import { LogoMark } from "../../brand/Logo.tsx";
import { useTypewriter } from "../../lib/useTypewriter.ts";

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

/** Around every form that has to do with signing in. */
export function AuthFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-h-svh bg-paper lg:grid-cols-2">
      <div className="flex flex-col px-6 py-8 sm:px-12">
        <div className="flex justify-end"><ThemeToggle /></div>
        <main className="mx-auto flex w-full max-w-[350px] flex-1 flex-col justify-center pb-16">
          <Link to="/" aria-label={`${BRAND} home`} className="mb-10 w-fit transition-opacity hover:opacity-80">
            <LogoMark className="size-13" />
          </Link>
          <h1 className="display mb-8 text-[28px]">{title}</h1>
          {children}
        </main>
      </div>
      <Art />
    </div>
  );
}
