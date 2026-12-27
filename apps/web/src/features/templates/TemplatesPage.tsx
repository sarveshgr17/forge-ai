import { useState } from "react";
import { BRAND } from "../../brand/brand.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { SearchField } from "../../components/ui/Field.tsx";
import { cn } from "../../lib/cn.ts";
import { useStartFromPrompt } from "../projects/prompt.ts";
import { TemplateArt } from "./TemplateArt.tsx";
import { TemplateCard } from "./TemplateCard.tsx";
import { findTemplates, type Template, TEMPLATE_CATEGORIES, type TemplateCategory } from "./templates.ts";

/** For everybody. Visitors sign up before their app is built. */
export function TemplatesPage() {
  const start = useStartFromPrompt();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<TemplateCategory>();
  const [open, setOpen] = useState<Template>();
  const close = () => { setOpen(undefined); };
  const shown = findTemplates(search.trim().toLowerCase(), category);
  return (
    <div className="mx-auto w-full max-w-[1200px] px-5 py-12 sm:px-8 sm:py-16">
      <div className="mx-auto max-w-2xl text-center">
        <span className="inline-block rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-fg-2">
          {BRAND} templates
        </span>
        <h1 className="display mt-5 text-[36px] leading-[1.05] sm:text-[48px]">
          Website and app templates<br />built with AI
        </h1>
        <p className="mt-4 text-base text-fg-3">Pick a starting point, then change anything by chatting.</p>
        <SearchField
          label="Search templates"
          value={search}
          onChange={setSearch}
          className="mx-auto mt-8 max-w-md"
          inputClassName="h-12 pl-10 text-[15px]"
        />
      </div>
      <div role="group" aria-label="Category" className="mt-10 flex flex-wrap justify-center gap-1.5">
        {[undefined, ...TEMPLATE_CATEGORIES].map((one) => (
          <button
            key={one ?? "All"}
            type="button"
            aria-pressed={category === one}
            onClick={() => { setCategory(one); }}
            className={cn(
              "h-8 rounded-full border px-4 transition-colors",
              category === one
                ? "border-transparent bg-inverse font-medium text-fg-inverse"
                : "border-line bg-surface text-fg-2 hover:border-line-strong hover:text-fg",
            )}
          >
            {one ?? "All"}
          </button>
        ))}
      </div>
      <p className="mt-10 mb-5 text-fg-3" aria-live="polite">
        {shown.length === 1 ? "1 template" : `${String(shown.length)} templates`}
      </p>
      {shown.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-line-strong px-6 py-16 text-center text-fg-3">
          No templates match “{search}”.
        </p>
      ) : (
        <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((template) => (
            <TemplateCard key={template.id} template={template} hasDescription onClick={() => { setOpen(template); }} />
          ))}
        </ul>
      )}
      {open && (
        <Dialog
          title={open.title}
          description={open.description}
          className="max-w-xl"
          art={<TemplateArt {...open.art} className="-mx-6 -mt-6 mb-6 aspect-[16/7] rounded-t-2xl" />}
          onClose={close}
        >
          <p className="mb-1.5 text-xs font-medium text-fg-3">The first message that {BRAND} will get</p>
          <p className="max-h-40 overflow-y-auto rounded-xl border border-line bg-well p-3.5 leading-relaxed text-fg-2">
            {open.prompt}
          </p>
          <div className="mt-6 flex justify-end gap-2">
            <Button look="quiet" onClick={close}>Cancel</Button>
            <Button look="primary" onClick={() => { start(open.prompt); }}>Use this template</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
