import { carrierOf } from "@forge/telemetry";
import type { Logger } from "pino";

/** Far shorter than the idle time, and long enough to spare the API. */
const INTERVAL_MS = 60_000;
const TIMEOUT_MS = 5000;

/**
 * Tells the API that a sandbox is in use, at most once per interval. Nobody waits for it, and
 * a report that fails is made up for by the next one.
 */
export function createActivityReporter({
  api,
  log,
  intervalMs = INTERVAL_MS,
}: {
  api: { url: string; token: string };
  log: Logger;
  intervalMs?: number | undefined;
}): (sessionId: string) => void {
  const reportedAt = new Map<string, number>();

  async function report(sessionId: string): Promise<void> {
    const response = await fetch(`${api.url}/internal/sandboxes/${sessionId}/activity`, {
      method: "POST",
      headers: { authorization: `Bearer ${api.token}`, ...carrierOf() },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
    });
    await response.body?.cancel();
    // 404: the sandbox has just ended.
    if (!response.ok && response.status !== 404) {
      throw new Error(`The API answered ${String(response.status)}`);
    }
  }

  return (sessionId) => {
    const now = Date.now();
    const last = reportedAt.get(sessionId);
    if (last !== undefined && now - last < intervalMs) return;
    for (const [id, at] of reportedAt) if (now - at >= intervalMs) reportedAt.delete(id);
    reportedAt.set(sessionId, now);
    report(sessionId).catch((error: unknown) => {
      log.warn({ err: error, sessionId }, "Could not report activity");
    });
  };
}
