import type { ReactNode } from "react";
import { type Duotone, duotone } from "../../brand/duotone.ts";
import { cn } from "../../lib/cn.ts";
import type { ArtKind } from "./templates.ts";

const Win = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div
    className={cn(
      "absolute overflow-hidden rounded-t-xl bg-wire-window ring-1 ring-fg/10 shadow-[0_10px_34px_-10px_rgba(0,0,0,0.35)]",
      className,
    )}
  >
    <div className="flex items-center gap-1 border-b border-wire-faint px-2.5 py-2">
      {[0, 1, 2].map((i) => (
        <span key={i} className="h-1.5 w-1.5 rounded-full bg-wire-bar" />
      ))}
    </div>
    {children}
  </div>
);
const Bar = ({ w, h = 2, c = "bg-wire-bar" }: { w: string; h?: number; c?: string }) => (
  <div className={cn("rounded-full", c)} style={{ width: w, height: h * 4 }} />
);

/** The one shape in each drawing that stands out. */
const STRONG = "bg-wire-strong";

/** A small drawing of the app that a template makes. */
export function TemplateArt({
  kind,
  colors,
  className,
}: {
  kind: ArtKind;
  colors: Duotone;
  className?: string;
}) {
  return (
    <div aria-hidden className={cn("duotone duotone-fill relative overflow-hidden", className)} style={duotone(colors)}>
      {kind === "browser" && (
        <Win className="inset-x-[11%] bottom-0 top-[16%]">
          <div className="space-y-2 p-3">
            <Bar w="45%" h={2.5} />
            <Bar w="68%" c="bg-wire-block" />
            <div className="bg-wire-block mt-2 flex h-14 items-end rounded-lg p-2">
              <div className={cn("h-2 w-8 rounded-full", STRONG)} />
            </div>
            <div className="flex gap-2">
              <div className="h-7 flex-1 rounded-md bg-wire-faint" />
              <div className="h-7 flex-1 rounded-md bg-wire-faint" />
              <div className="h-7 flex-1 rounded-md bg-wire-faint" />
            </div>
          </div>
        </Win>
      )}
      {kind === "phone" && (
        <div className="absolute inset-x-0 bottom-0 top-[12%] mx-auto w-[34%] min-w-[96px] overflow-hidden rounded-t-[22px] border-[5px] border-b-0 border-wire-bar bg-wire-window">
          <div className="mx-auto mt-1.5 h-2 w-10 rounded-full bg-wire-bar" />
          <div className="space-y-2 p-2.5">
            <Bar w="60%" h={2} />
            <div className="bg-wire-block h-16 rounded-xl" />
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-2">
                <span className={cn("h-5 w-5 rounded-full", i === 0 ? STRONG : "bg-wire-block")} />
                <Bar w="55%" c="bg-wire-block" />
              </div>
            ))}
          </div>
        </div>
      )}
      {kind === "dashboard" && (
        <Win className="inset-x-[8%] bottom-0 top-[14%]">
          <div className="flex h-full gap-2 p-2.5">
            <div className="w-1/5 space-y-2 pt-1">
              {[0, 1, 2, 3, 4].map((i) => (
                <Bar key={i} w="100%" h={1.5} c="bg-wire-block" />
              ))}
            </div>
            <div className="flex-1 space-y-2">
              <div className="flex gap-2">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-9 flex-1 rounded-md bg-wire-faint" />
                ))}
              </div>
              <div className="flex h-[70px] items-end gap-1.5 rounded-md bg-wire-faint p-2">
                {[40, 65, 50, 80, 60, 95, 72, 88].map((h, i) => (
                  <div key={i} className={cn("flex-1 rounded-sm", h === 95 ? STRONG : "bg-wire-block")} style={{ height: `${String(h)}%` }} />
                ))}
              </div>
            </div>
          </div>
        </Win>
      )}
      {kind === "cards" && (
        <Win className="inset-x-[9%] bottom-0 top-[14%]">
          <div className="grid grid-cols-3 gap-2 p-2.5">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="space-y-1.5">
                <div className={cn("aspect-square rounded-lg", i % 2 ? "bg-wire-faint" : "bg-wire-block")} />
                <Bar w="80%" h={1.5} />
                <Bar w="40%" h={1.5} c={i === 0 ? STRONG : "bg-wire-block"} />
              </div>
            ))}
          </div>
        </Win>
      )}
      {kind === "board" && (
        <Win className="inset-x-[9%] bottom-0 top-[14%]">
          <div className="grid grid-cols-3 gap-2 p-2.5">
            {[3, 2, 4].map((n, c) => (
              <div key={c} className="space-y-1.5 rounded-lg bg-wire-faint p-1.5">
                <Bar w="50%" h={1.5} />
                {Array.from({ length: n }, (_, i) => (
                  <div key={i} className="rounded-md bg-wire-window p-1.5 shadow-xs">
                    <Bar w="85%" h={1.5} />
                    <div className={cn("mt-1.5 h-1.5 w-6 rounded-full", c === 1 && i === 0 ? STRONG : "bg-wire-block")} />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </Win>
      )}
    </div>
  );
}
