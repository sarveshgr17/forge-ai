import { TemplateArt } from "./TemplateArt.tsx";
import type { Template } from "./templates.ts";

export function TemplateCard({
  template: { title, tag, description, art },
  hasDescription = false,
  isDisabled = false,
  onClick,
}: {
  template: Template;
  hasDescription?: boolean;
  isDisabled?: boolean;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-label={title}
        disabled={isDisabled}
        onClick={onClick}
        className="flex size-full flex-col items-stretch animate-fade-in overflow-hidden rounded-[22px] border border-line bg-surface p-2 text-left shadow-surface outline-none transition-[border-color,box-shadow,translate] duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-float focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-60"
      >
        <TemplateArt {...art} className="aspect-[16/10] rounded-2xl" />
        <span className="block px-2.5 pt-3 pb-2">
          <span className="block text-xs text-fg-3">{tag}</span>
          <span className="mt-0.5 block truncate font-semibold tracking-[-0.015em] text-fg-heading">{title}</span>
          {hasDescription && <span className="mt-1 line-clamp-2 text-fg-3">{description}</span>}
        </span>
      </button>
    </li>
  );
}
