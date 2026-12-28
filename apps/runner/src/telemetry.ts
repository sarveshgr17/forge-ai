import { createRegistry, inSpan } from "@forge/telemetry";
import { Counter, Histogram, type Registry } from "prom-client";
import type { SandboxProvider } from "./providers/types.ts";

type Step = "create" | "sync" | "install" | "build" | "start" | "wait";

/** What the runner measures. Labels never name a sandbox. */
export interface Metrics {
  registry: Registry;
  job: (queue: string, outcome: "completed" | "failed") => void;
  step: (step: Step, seconds: number) => void;
}

export function createMetrics(): Metrics {
  const registry = createRegistry();
  const registers = [registry];
  const jobs = new Counter({
    name: "forge_runner_jobs_total",
    help: "Attempts at jobs, by how they ended",
    labelNames: ["queue", "outcome"],
    registers,
  });
  const steps = new Histogram({
    name: "forge_deploy_step_duration_seconds",
    help: "Time that each step of a deploy, a pushed edit or a check takes, also if it fails",
    labelNames: ["step"],
    buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60, 120, 300],
    registers,
  });
  return {
    registry,
    job: (queue, outcome) => { jobs.inc({ queue, outcome }); },
    step: (step, seconds) => { steps.observe({ step }, seconds); },
  };
}

/** The same provider, with a span and a measurement for each slow step. */
export function measureProvider(provider: SandboxProvider, metrics: Metrics): SandboxProvider {
  const measure = <T>(step: Step, run: () => Promise<T>): Promise<T> =>
    inSpan(`sandbox ${step}`, {}, async () => {
      const start = performance.now();
      try {
        return await run();
      } finally {
        metrics.step(step, (performance.now() - start) / 1000);
      }
    });
  return {
    create: (spec) => measure("create", () => provider.create(spec)),
    sync: (sessionId, changes) => measure("sync", () => provider.sync(sessionId, changes)),
    install: (sessionId) => measure("install", () => provider.install(sessionId)),
    build: (sessionId) => measure("build", () => provider.build(sessionId)),
    readSite: (sessionId) => provider.readSite(sessionId),
    start: (sessionId) => measure("start", () => provider.start(sessionId)),
    stop: (sessionId) => provider.stop(sessionId),
    waitUntilReady: (sessionId) => measure("wait", () => provider.waitUntilReady(sessionId)),
    destroy: (sessionId) => provider.destroy(sessionId),
    list: () => provider.list(),
  };
}
