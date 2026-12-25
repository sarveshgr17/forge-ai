import { createRegistry } from "@forge/telemetry";
import { Gauge, Histogram, type Registry } from "prom-client";

/** What the preview proxy measures. Labels never name a preview. */
export interface Metrics {
  registry: Registry;
  /** `app` means that a sandbox answered, and `proxy` that we did, for example to refuse. */
  request: (kind: "app" | "proxy", status: string, seconds: number) => void;
}

export function createMetrics(openWebSockets: () => number): Metrics {
  const registry = createRegistry();
  const registers = [registry];
  const requests = new Histogram({
    name: "forge_preview_request_duration_seconds",
    help: "Time until a preview's request was answered in full, or given up",
    labelNames: ["kind", "status"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
    registers,
  });
  new Gauge({
    name: "forge_preview_websockets",
    help: "Open WebSockets",
    registers,
    collect() { this.set(openWebSockets()); },
  });
  return {
    registry,
    request: (kind, status, seconds) => { requests.observe({ kind, status }, seconds); },
  };
}
