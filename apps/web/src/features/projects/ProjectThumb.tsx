import { type Duotone, duotone } from "../../brand/duotone.ts";
import { cn } from "../../lib/cn.ts";
import { pick } from "../../lib/pick.ts";

const PALETTES: [Duotone, ...Duotone[]] = [
  { light: ["#f4f4f2", "#e8e8e4"], dark: ["#232322", "#1a1a19"] },
  { light: ["#f6f6f4", "#ebebe8"], dark: ["#262625", "#1c1c1b"] },
  { light: ["#f1f1ef", "#e4e4e0"], dark: ["#212120", "#181817"] },
  { light: ["#f5f5f4", "#e6e6e4"], dark: ["#252524", "#1a1a1a"] },
  { light: ["#f2f2f0", "#e7e7e3"], dark: ["#222221", "#1b1b1a"] },
  { light: ["#f3f3f2", "#e2e2df"], dark: ["#272726", "#1b1b1a"] },
];
const LAYOUTS = ["page", "grid", "sidebar"] as const;

/** Stands in for a screenshot, which only a running preview could give. The same for the same project. */
export function ProjectThumb({ id, className }: { id: string; className?: string }) {
  const layout = pick(LAYOUTS, `layout ${id}`);
  return (
    <div
      aria-hidden
      className={cn("duotone duotone-fill relative overflow-hidden border border-line", className)}
      style={duotone(pick(PALETTES, id))}
    >
      <div className="absolute inset-x-[13%] bottom-0 top-[18%] overflow-hidden rounded-t-xl bg-wire-window ring-1 ring-fg/10 shadow-[0_8px_30px_-8px_rgba(0,0,0,0.25)]">
        <div className="flex items-center gap-1 border-b border-wire-faint px-2.5 py-2">
          <span className="h-1.5 w-1.5 rounded-full bg-wire-bar" />
          <span className="h-1.5 w-1.5 rounded-full bg-wire-bar" />
          <span className="h-1.5 w-1.5 rounded-full bg-wire-bar" />
        </div>
        {layout === "page" && (
          <div className="space-y-2 p-3">
            <div className="h-2.5 w-2/3 rounded-full bg-wire-bar" />
            <div className="h-2 w-1/2 rounded-full bg-wire-block" />
            <div className="bg-wire-block mt-3 h-12 rounded-lg" />
          </div>
        )}
        {layout === "grid" && (
          <div className="grid grid-cols-3 gap-2 p-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className={cn("h-9 rounded-md", i === 0 ? "bg-wire-block" : "bg-wire-faint")} />
            ))}
          </div>
        )}
        {layout === "sidebar" && (
          <div className="flex gap-2 p-3">
            <div className="w-1/4 space-y-2">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-2 rounded-full bg-wire-block" />
              ))}
            </div>
            <div className="flex-1 space-y-2">
              <div className="h-2.5 w-3/4 rounded-full bg-wire-bar" />
              <div className="bg-wire-block h-14 rounded-lg" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
