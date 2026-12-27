import { Code2, Lock, MonitorSmartphone, Sparkles, Users } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";

function Card({
  icon,
  title,
  children,
  visual,
  className,
  tone = "well",
}: {
  icon?: ReactNode;
  title: string;
  children: ReactNode;
  visual?: ReactNode;
  className?: string;
  tone?: "well" | "gradient";
}) {
  return (
    <article
      className={cn(
        "relative isolate flex flex-col overflow-clip rounded-card p-7",
        tone === "well" ? "bg-well" : "bg-linear-to-t/srgb from-brand-deep via-brand-blue to-brand-violet text-white",
        className,
      )}
    >
      {icon && <div className="mb-5">{icon}</div>}
      {visual && <div className="my-auto">{visual}</div>}
      <div className={visual ? "mt-6" : "mt-auto"}>
        <h3
          className={cn("text-lg font-semibold", tone === "well" ? "text-fg-heading" : "text-white")}
          style={{ letterSpacing: "-0.02em" }}
        >
          {title}
        </h3>
        <p className={cn("mt-2 text-base leading-6", tone === "well" ? "text-fg-3" : "text-white/90")}>{children}</p>
      </div>
    </article>
  );
}

const Line = ({ w, c }: { w: string; c: string }) => (
  <span className={cn("block h-2 rounded-full", c)} style={{ width: w }} />
);

function ChatVisual() {
  return (
    <div className="mx-auto flex w-full max-w-[380px] flex-col gap-3">
      <div className="ml-auto max-w-[78%] rounded-2xl rounded-br-md bg-white/90 px-4 py-2.5 text-sm text-neutral-800 shadow-surface">
        Build a habit tracker with streaks and a heatmap
      </div>
      <div className="max-w-[88%] rounded-2xl rounded-bl-md bg-black/25 p-3 text-sm text-white backdrop-blur-md">
        <p className="mb-2 text-[13px]">Setting up the project and writing the first screens…</p>
        {["package.json", "src/App.tsx", "src/components/Heatmap.tsx"].map((f, i) => (
          <div
            key={f}
            className="mb-1.5 flex items-center gap-2 rounded-lg bg-white/15 px-2.5 py-1.5 font-mono text-xs last:mb-0"
          >
            <span className={cn("h-2 w-2 rounded-full", i === 2 ? "animate-pulse bg-amber-300" : "bg-emerald-300")} />{" "}
            {f}
          </div>
        ))}
      </div>
    </div>
  );
}

function CodeVisual() {
  const rows: [string, string, string][] = [
    ["18%", "bg-fuchsia-400/70", "34%"],
    ["6%", "bg-sky-400/70", "52%"],
    ["10%", "bg-amber-400/70", "40%"],
    ["10%", "bg-emerald-400/70", "28%"],
    ["16%", "bg-sky-400/70", "46%"],
    ["16%", "bg-fuchsia-400/70", "30%"],
    ["10%", "bg-amber-400/70", "22%"],
    ["6%", "bg-emerald-400/70", "38%"],
  ];
  return (
    <div className="mx-auto w-full max-w-[420px] overflow-hidden rounded-xl border border-line bg-surface shadow-surface">
      <div className="flex items-center gap-1.5 border-b border-line px-3 py-2">
        <span className="h-2 w-2 rounded-full bg-fg-4/50" />
        <span className="h-2 w-2 rounded-full bg-fg-4/50" />
        <span className="h-2 w-2 rounded-full bg-fg-4/50" />
        <span className="ml-3 font-mono text-[11px] text-fg-3">src/App.tsx</span>
      </div>
      <div className="space-y-2.5 p-4">
        {rows.map(([indent, color, w], i) => (
          <div key={i} className="flex items-center gap-2">
            <span style={{ marginRight: indent }} className="w-4 text-right font-mono text-[10px] text-fg-4">{i + 1}</span>
            <Line w={w} c={color} />
            <Line w="18%" c="bg-fg/15" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** What the product is good at. */
export function Bento() {
  const icon = (n: ReactNode, tint: string) => (
    <span className={cn("grid h-10 w-10 place-items-center rounded-xl", tint)}>{n}</span>
  );
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card
        tone="gradient"
        title="Chat your way to a working app"
        className="min-h-[480px]"
        icon={<Sparkles size={22} className="text-white" />}
        visual={<ChatVisual />}
      >
        Describe it in plain language. Files appear in the editor as they are written, so you watch the app take
        shape.
      </Card>
      <Card
        title="Real code, always yours"
        className="min-h-[480px]"
        icon={<Code2 size={22} className="text-accent-fg" />}
        visual={<CodeVisual />}
      >
        Every file is plain React and Tailwind that you can read, copy and edit in the built-in code editor. Each change
        is a version that you can go back to.
      </Card>
      <div className="grid gap-4 md:col-span-2 md:grid-cols-3">
        <Card
          title="Built to share"
          icon={icon(<Users size={20} className="text-accent-fg" />, "bg-accent/10")}
          className="min-h-[220px]"
        >
          Add teammates as editors or viewers and work on the same project together.
        </Card>
        <Card
          title="Preview on any screen"
          icon={icon(<MonitorSmartphone size={20} className="text-brand-violet" />, "bg-brand-violet/10")}
          className="min-h-[220px]"
        >
          Check your app at desktop, tablet and phone sizes before you share it.
        </Card>
        <Card
          title="Private by default"
          icon={icon(<Lock size={20} className="text-brand-rose" />, "bg-brand-rose/10")}
          className="min-h-[220px]"
        >
          Projects are only visible to the people you add, and previews only open for them.
        </Card>
      </div>
    </div>
  );
}
