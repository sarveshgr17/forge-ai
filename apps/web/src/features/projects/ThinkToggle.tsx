import { Lightbulb } from "lucide-react";
import { Button } from "../../components/ui/Button.tsx";
import { Tip } from "../../components/ui/Tip.tsx";
import { cn } from "../../lib/cn.ts";
import { useBilling } from "../billing/useBilling.ts";

export interface Think {
  /** Whether the next message thinks. Never while none is left. */
  isOn: boolean;
  /** Messages left today. Undefined if there is no limit, or it is not known yet. */
  left: number | undefined;
  toggle: () => void;
}

export function useThink(isWanted: boolean, onChange: (isWanted: boolean) => void): Think {
  const think = useBilling().data?.usage.think;
  const left = think && think.limit !== null ? Math.max(0, think.limit - think.used) : undefined;
  return { isOn: isWanted && left !== 0, left, toggle: () => { onChange(!isWanted); } };
}

/** For messages that are worth more tokens: the AI thinks harder, and the app is built before it is saved. */
export function ThinkToggle({ think: { isOn, left, toggle } }: { think: Think }) {
  const rest = left === undefined ? "" : left === 0 ? " · none left until midnight UTC" : ` · ${String(left)} left today`;
  return (
    <Tip label="Thinks harder, and fixes build errors before saving. Uses more of your daily limit.">
      <Button
        look="quiet"
        size="sm"
        aria-pressed={isOn}
        disabled={left === 0}
        onClick={toggle}
        className={cn("gap-1.5 px-2.5 font-normal", isOn && "bg-accent/10 text-accent hover:bg-accent/15 hover:text-accent")}
      >
        <Lightbulb className="size-3.5" />
        <span>Think{rest}</span>
      </Button>
    </Tip>
  );
}
