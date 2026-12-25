import { z } from "zod";

/** There is nothing here for the database or object storage, and there must not be. */
const envSchema = z.object({
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** What Prometheus sends. Without one, nothing listens for it. */
  METRICS_TOKEN: z.union([z.literal(""), z.string().min(32)]).default(""),
  /** The runner's only port. Never publish it. */
  METRICS_PORT: z.coerce.number().int().min(0).max(65_535).default(9464),
  /** Where traces go. Without one there are none. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.union([z.literal(""), z.url()]).default(""),
  INTERNAL_API_URL: z.url(),
  INTERNAL_API_TOKEN: z.string().min(32),
  REDIS_URL: z.string().min(1),
  /** Must be the same for the API and the runner. */
  QUEUE_PREFIX: z.string().min(1).default("forge:jobs"),
  /** Must be the same for the API and the runner. */
  SANDBOX_PROVIDER: z.enum(["DOCKER", "K8S"]).default("DOCKER"),
  /** For DOCKER: the socket proxy, never the socket itself. */
  DOCKER_API_URL: z.url({ protocol: /^http$/ }).default("http://docker-socket-proxy:2375"),
  /** For K8S. The cluster itself comes from the pod's service account, or from KUBECONFIG. */
  K8S_SANDBOX_NAMESPACE: z.string().min(1).default("forge-sandbox"),
  /** Built from infra/sandbox, in a registry that the cluster can pull from. */
  K8S_SANDBOX_IMAGE: z.string().default(""),
  /** How many deploys run at once. */
  RUNNER_CONCURRENCY: z.coerce.number().int().positive().default(2),
}).superRefine((env, context) => {
  if (env.SANDBOX_PROVIDER === "K8S" && env.K8S_SANDBOX_IMAGE === "") {
    context.addIssue({ code: "custom", path: ["K8S_SANDBOX_IMAGE"], message: "Needed for K8S" });
  }
});

export type ProviderConfig =
  | { kind: "DOCKER"; apiUrl: URL }
  | { kind: "K8S"; namespace: string; image: string };

export interface Config {
  logLevel: string;
  api: { url: string; token: string };
  redisUrl: string;
  queuePrefix: string;
  provider: ProviderConfig;
  concurrency: number;
  telemetry: { metricsToken: string; metricsPort: number; otlpEndpoint: string };
}

/** Throws an error that names every invalid variable, but never its value. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  const { data } = parsed;
  return {
    logLevel: data.LOG_LEVEL,
    api: { url: data.INTERNAL_API_URL, token: data.INTERNAL_API_TOKEN },
    redisUrl: data.REDIS_URL,
    queuePrefix: data.QUEUE_PREFIX,
    provider:
      data.SANDBOX_PROVIDER === "K8S"
        ? { kind: "K8S", namespace: data.K8S_SANDBOX_NAMESPACE, image: data.K8S_SANDBOX_IMAGE }
        : { kind: "DOCKER", apiUrl: new URL(data.DOCKER_API_URL) },
    concurrency: data.RUNNER_CONCURRENCY,
    telemetry: {
      metricsToken: data.METRICS_TOKEN,
      metricsPort: data.METRICS_PORT,
      otlpEndpoint: data.OTEL_EXPORTER_OTLP_ENDPOINT,
    },
  };
}
