import { useId } from "react";
import { cn } from "../lib/cn.ts";

interface Layer {
  color: string;
  /** How far right of the middle. Each colour has its own side, so that they mix only where they meet. */
  x: number;
  y: number;
  stretch: number;
  peak: number;
  /** Two circles at (±x, y). Opaque up to `core` of the radius, then fading to nothing. */
  lobe: { x: number; y: number; r: number; core: number };
  /** A square turned by 45°, squashed, and moved down by `drop`. `fade` is its soft edge. */
  base: { size: number; squash: number; drop: number; fade: number };
}

/** Back to front, on a canvas of 1200 × 1210. */
const LAYERS: Layer[] = [
  { color: "var(--glow-1)", x: 0, y: 834.7, stretch: 1.014, peak: 1, lobe: { x: 229, y: -226.9, r: 329, core: 0.592 }, base: { size: 626.2, squash: 0.852, drop: 43.8, fade: 0.214 } },
  { color: "var(--glow-2)", x: -150, y: 822, stretch: 1.02, peak: 0.989, lobe: { x: 195.4, y: -166.1, r: 245.2, core: 0.701 }, base: { size: 540.8, squash: 0.962, drop: 7.1, fade: 0.135 } },
  { color: "var(--glow-3)", x: 40, y: 818, stretch: 1.038, peak: 1, lobe: { x: 151.4, y: -148, r: 229.2, core: 0.491 }, base: { size: 439.2, squash: 0.73, drop: 43.9, fade: 0.265 } },
  { color: "var(--glow-4)", x: 165, y: 742, stretch: 1.085, peak: 0.998, lobe: { x: 107.1, y: -102.4, r: 181.7, core: 0.358 }, base: { size: 364.2, squash: 0.746, drop: 24.9, fade: 0.32 } },
  { color: "var(--glow-highlight)", x: 215, y: 752, stretch: 1.2, peak: 0.9, lobe: { x: 60, y: -90, r: 150, core: 0.1 }, base: { size: 250, squash: 0.7, drop: 10, fade: 0.45 } },
];

/** The part of the canvas that each place shows. */
const VIEWS = { hero: "303.3 219.1 593.3 348.3", band: "179.1 326.3 841.8 292.3" };

const STEPS = Array.from({ length: 13 }, (_, index) => index / 12);
/** Makes edges look like light. A linear fade looks like a gradient. */
const smooth = (t: number) => t * t * (3 - 2 * t);

/** From `peak` at `from` to nothing at the end. */
const fadeOut = (from: number, peak: number) =>
  STEPS.map((t) => ({ offset: from + (1 - from) * t, opacity: peak * (1 - smooth(t)) }));
/** Fades in over the first `edge` of the way, and out over the last. */
const plateau = (edge: number, peak: number) => [
  ...STEPS.map((t) => ({ offset: edge * t, opacity: peak * smooth(t) })),
  ...STEPS.map((t) => ({ offset: 1 - edge + edge * t, opacity: peak * (1 - smooth(t)) })),
];

const Stops = ({ stops, color }: { stops: ReturnType<typeof fadeOut>; color: string }) =>
  stops.map(({ offset, opacity }, index) => (
    <stop key={index} offset={offset} style={{ stopColor: color }} stopOpacity={opacity} />
  ));

function Glow({ id, layer: { color, x, y, stretch, peak, lobe, base } }: { id: string; layer: Layer }) {
  const square = { x: -base.size / 2, y: -base.size / 2, width: base.size, height: base.size };
  return (
    <g transform={`translate(${String(600 + x)} ${String(y)}) scale(${String(stretch)} 1)`}>
      <radialGradient id={`${id}l`}><Stops stops={fadeOut(lobe.core, peak)} color={color} /></radialGradient>
      <linearGradient id={`${id}x`}><Stops stops={plateau(base.fade, peak)} color={color} /></linearGradient>
      <linearGradient id={`${id}y`} x2="0" y2="1"><Stops stops={plateau(base.fade, 1)} color="#fff" /></linearGradient>
      <mask id={`${id}m`} maskUnits="userSpaceOnUse" {...square} style={{ maskType: "alpha" }}>
        <rect {...square} fill={`url(#${id}y)`} />
      </mask>
      <circle cx={-lobe.x} cy={lobe.y} r={lobe.r} fill={`url(#${id}l)`} />
      <circle cx={lobe.x} cy={lobe.y} r={lobe.r} fill={`url(#${id}l)`} />
      <g transform={`translate(0 ${String(base.drop)}) scale(1 ${String(base.squash)}) rotate(45)`}>
        <rect {...square} fill={`url(#${id}x)`} mask={`url(#${id}m)`} />
      </g>
    </g>
  );
}

/**
 * Glowing arches at dusk, each colour further right than the last, which fill their positioned parent. All gradients with soft,
 * transparent edges, so they fit any size. The colours follow the theme; `className="dark"` keeps
 * the dark ones where the background is always dark.
 */
export function HeroArt({
  view = "hero",
  drift = false,
  className,
}: {
  view?: keyof typeof VIEWS;
  drift?: boolean;
  className?: string;
}) {
  const id = useId().replace(/\W/g, ""); // colons do not work in url(#…)
  return (
    <div aria-hidden="true" className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)}>
      <svg
        focusable="false"
        viewBox={VIEWS[view]}
        preserveAspectRatio="xMidYMax slice"
        className={cn("absolute inset-0 size-full", drift && "hero-drift")}
      >
        {LAYERS.map((layer, index) => <Glow key={layer.color} id={`art${id}${String(index)}`} layer={layer} />)}
      </svg>
    </div>
  );
}
