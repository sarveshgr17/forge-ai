import { cn } from "../../lib/cn.ts";

export const Skeleton = ({ className }: { className?: string }) => (
  <div aria-hidden="true" className={cn("animate-pulse rounded-lg bg-fg/[0.07]", className)} />
);
