import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { PrismaClient } from "../../apps/api/src/lib/prisma.ts";
import { createMetrics as createApiMetrics } from "../../apps/api/src/telemetry.ts";
import { createMetrics as createProxyMetrics } from "../../apps/preview-proxy/src/telemetry.ts";
import { createMetrics as createRunnerMetrics } from "../../apps/runner/src/telemetry.ts";

const read = (path: string) => readFileSync(join(import.meta.dirname, "../../infra", path), "utf8");

/** Every series of ours that exists, so that renaming one cannot quietly empty a panel. */
const names = [
  createApiMetrics({} as PrismaClient), createRunnerMetrics(), createProxyMetrics(() => 0),
].flatMap(({ registry }) => registry.getMetricsAsArray().map(({ name }) => name));

it.each(["grafana/dashboards/forge.json", "prometheus/alerts.yml"])("%s uses only metrics that exist", (path) => {
  const used = [...new Set(read(path).match(/\bforge_\w+/g) ?? [])];
  expect(used.length).toBeGreaterThan(3);
  const unknown = used.filter((name) => !names.includes(name.replace(/_(?:bucket|sum|count)$/, "")));
  expect(unknown).toEqual([]);
});

it("the dashboard shows what SPEC 3.5 asks for", () => {
  const dashboard = read("grafana/dashboards/forge.json");
  for (const name of [
    "forge_ai_ttft_seconds", "forge_sandboxes_active", "forge_deploy_duration_seconds",
    "forge_http_request_duration_seconds", "forge_ai_tokens_total",
  ]) expect(dashboard).toContain(name);
});
