/** Two folded strips that make an F. The same shapes as in public/favicon.svg. */
export function LogoMark({ className = "size-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <path d="M4 4h24l-7 8h-9l-8 8z" className="fill-brand-600" />
      <path d="M12 14h11l-6 7h-5v7H4v-5z" className="fill-brand-300" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="inline-flex items-center gap-2 font-semibold tracking-tight text-ink-900">
      <LogoMark />
      Forge.ai
    </span>
  );
}
