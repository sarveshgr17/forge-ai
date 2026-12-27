import type { CSSProperties } from "react";

type Pair = readonly [from: string, to: string];

/** The two colours of a gradient, for each theme. */
export interface Duotone {
  light: Pair;
  dark: Pair;
}

/** For the `style` of an element with the class `duotone`. It and what is in it can use `duotone-fill`. */
export const duotone = ({ light, dark }: Duotone) =>
  ({
    "--duotone-light-from": light[0],
    "--duotone-light-to": light[1],
    "--duotone-dark-from": dark[0],
    "--duotone-dark-to": dark[1],
  }) as CSSProperties;
