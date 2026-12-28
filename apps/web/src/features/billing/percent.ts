/**
 * A share of the daily limit, as users see it. They never see tokens (D112). Rounded down, so
 * that 100% means that nothing is left, and something small does not look like nothing.
 */
export function percentOf(tokens: number, limit: number): string {
  const percent = Math.floor((tokens / limit) * 100);
  return percent === 0 && tokens > 0 ? "<1%" : `${String(percent)}%`;
}
