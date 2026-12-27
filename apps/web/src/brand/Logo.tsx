import { useId } from "react";
import { Link } from "react-router";
import { cn } from "../lib/cn.ts";
import { BRAND } from "./brand.ts";

const HEARTH = "M4 29V13C4 7.5 8.5 3 14 3H29C29 7.7 25.2 11.5 20.5 11.5H15C13.6 11.5 12.5 12.6 12.5 14V20.5C12.5 25.2 8.7 29 4 29Z";
const EMBER = "M15 14H26C26 18.7 22.2 22.5 17.5 22.5H15Z";

/** An F that is a hearth, with an ember in it. The same shapes and colours as in public/favicon.svg. */
export function LogoMark({ className = "size-6", isPlain = false }: { className?: string; isPlain?: boolean }) {
  // One id for each mark: a gradient inside a hidden mark would not paint the others.
  const heat = `heat-${useId().replaceAll(":", "")}`;
  return (
    <svg viewBox="0 0 32 32" className={cn("shrink-0", className)} aria-hidden="true">
      {!isPlain && (
        <defs>
          <linearGradient id={heat} x1="6" y1="29" x2="26" y2="3" gradientUnits="userSpaceOnUse">
            <stop stopColor="var(--color-brand-blue)" />
            <stop offset="0.55" stopColor="var(--color-brand-violet)" />
            <stop offset="1" stopColor="var(--color-brand-rose)" />
          </linearGradient>
        </defs>
      )}
      <path d={HEARTH} fill={isPlain ? "var(--color-brand-cream)" : `url(#${heat})`} />
      <path d={EMBER} fill={isPlain ? "var(--color-brand-cream)" : "var(--color-brand-blush)"} opacity={isPlain ? 0.7 : 1} />
    </svg>
  );
}

export function Logo({ to = "/", className }: { to?: string; className?: string }) {
  return (
    <Link
      to={to}
      aria-label={`${BRAND} home`}
      className={cn("flex items-center gap-1.5 rounded-md transition-opacity hover:opacity-75", className)}
    >
      <LogoMark />
      <span className="text-[19px] font-semibold tracking-[-0.045em] text-fg-heading">{BRAND}</span>
    </Link>
  );
}
