import { createRegistry } from "@forge/telemetry";
import { Counter, Gauge, Histogram, type Registry } from "prom-client";
import type { PrismaClient } from "./lib/prisma.ts";
import type { TokenUsage } from "./modules/billing/quota.ts";

/** What the API measures. Labels never name a user, a project or a sandbox. */
export interface Metrics {
  registry: Registry;
  /** For a stream this is the time until it starts, not how long it stays open. */
  request: (labels: { method: string; route: string; status: string }, seconds: number) => void;
  /** From the user's message to the first thing that the model produces. */
  firstToken: (model: string, seconds: number) => void;
  /** A turn that is over and settled. */
  turn: (model: string, outcome: "completed" | "aborted" | "failed", usage: TokenUsage) => void;
  /** From the user's click to a running preview, or to the failure. */
  deploy: (outcome: string, seconds: number) => void;
}

export function createMetrics(prisma: PrismaClient): Metrics {
  const registry = createRegistry();
  const registers = [registry];
  const requests = new Histogram({
    name: "forge_http_request_duration_seconds",
    help: "Time to answer, or to start answering if the answer is a stream",
    labelNames: ["method", "route", "status"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers,
  });
  const firstTokens = new Histogram({
    name: "forge_ai_ttft_seconds",
    help: "Time from a chat message to the first token of the model",
    labelNames: ["model"],
    buckets: [0.1, 0.25, 0.5, 1, 2, 3, 5, 8, 13, 21, 34, 60],
    registers,
  });
  const turns = new Counter({
    name: "forge_ai_turns_total",
    help: "AI turns by how they ended",
    labelNames: ["model", "outcome"],
    registers,
  });
  const tokens = new Counter({
    name: "forge_ai_tokens_total",
    help: "Tokens charged to users. Without what the sweep charges for turns that a crash ended",
    labelNames: ["model", "type"],
    registers,
  });
  const deploys = new Histogram({
    name: "forge_deploy_duration_seconds",
    help: "Time from the request to a running preview, or to the error in `outcome`",
    labelNames: ["outcome"],
    buckets: [1, 2.5, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300],
    registers,
  });
  new Gauge({
    name: "forge_sandboxes_active",
    help: "Sandboxes with a live session. Every API instance reports all of them, so do not add up",
    registers,
    async collect() {
      try {
        this.set(await prisma.sandboxSession.count({ where: { endedAt: null } }));
      } catch {
        this.remove(); // unknown, which must not cost us the other metrics
      }
    },
  });

  return {
    registry,
    request: (labels, seconds) => { requests.observe(labels, seconds); },
    firstToken: (model, seconds) => { firstTokens.observe({ model }, seconds); },
    turn(model, outcome, { promptTokens, completionTokens, thinkingTokens }) {
      turns.inc({ model, outcome });
      tokens.inc({ model, type: "prompt" }, promptTokens);
      tokens.inc({ model, type: "completion" }, completionTokens);
      tokens.inc({ model, type: "thinking" }, thinkingTokens);
    },
    deploy: (outcome, seconds) => { deploys.observe({ outcome }, seconds); },
  };
}
