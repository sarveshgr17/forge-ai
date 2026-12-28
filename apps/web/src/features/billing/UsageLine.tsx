import type { DailyUsage } from "@forge/shared";
import { Link } from "react-router";
import { cn } from "../../lib/cn.ts";
import { percentOf } from "./percent.ts";

/** Close enough to the limit to say so. */
const WARN_AT = 0.8;

/** What the user has used today, in a line that leads to the billing page. */
export function UsageLine({ usage: { usedTokens, limitTokens } }: { usage: DailyUsage }) {
  const share = usedTokens / limitTokens;
  return (
    <Link
      to="/billing"
      className={cn(
        "mx-auto mt-2 block w-fit rounded text-center text-xs text-fg-3 tabular-nums outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent/50",
        share >= WARN_AT && "text-warning-fg",
        share >= 1 && "text-danger-fg",
      )}
    >
      {percentOf(usedTokens, limitTokens)} of today’s AI limit used
    </Link>
  );
}
