import { ChevronDown } from "lucide-react";

const ITEMS: [string, string][] = [
  [
    "What can I build?",
    "Websites, web apps, dashboards and internal tools: anything you can describe. The AI writes a React and Tailwind project and you refine it by chatting.",
  ],
  [
    "Do I need to know how to code?",
    "No. Describe what you want in plain language and ask for changes the same way. If you do code, you can read and change every file in the built-in editor.",
  ],
  [
    "Can I see and edit the code?",
    "Yes. The Code view has all of the project’s files, and shows new ones while the AI is writing them. Edit any of them and save.",
  ],
  [
    "Can I build with my team?",
    "Yes. Open Members to add people by email as owners, editors (they can chat and change the project) or viewers (read-only). They need an account first.",
  ],
  ["Who can see my projects?", "Only you and the people you add. Everything is behind your account."],
  [
    "Can I undo a change?",
    "Yes. Every change, by you or by the AI, is saved as a version. The history lists them all, and restoring one is a single click.",
  ],
];

export function Faq() {
  return (
    <div className="mx-auto max-w-[760px] divide-y divide-line rounded-card border border-line bg-surface px-2">
      {ITEMS.map(([q, a]) => (
        <details key={q} className="group px-5 py-1">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-base font-medium text-fg-heading outline-none [&::-webkit-details-marker]:hidden">
            {q}
            <ChevronDown
              size={18}
              className="shrink-0 text-fg-4 transition-transform duration-200 group-open:rotate-180"
            />
          </summary>
          <p className="pb-5 pr-8 text-[15px] leading-relaxed text-fg-3">{a}</p>
        </details>
      ))}
    </div>
  );
}
