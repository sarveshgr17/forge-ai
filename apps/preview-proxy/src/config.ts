import { isIP } from "node:net";
import { z } from "zod";

// Common multi-label public suffixes. A full Public Suffix List requires a dedicated library (e.g. tldts).
const MULTI_PART_SUFFIXES = new Set([
  "co.uk", "org.uk", "gov.uk", "ac.uk", "com.au", "net.au", "co.jp", "co.in", "com.br",
  "github.io", "pages.dev", "vercel.app", "workers.dev", "netlify.app",
]);

const isLocalHost = (hostname: string) =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname.endsWith(".test") ||
  isIP(hostname.replace(/^\[|\]$/g, "")) !== 0;

function registrableDomain(hostname: string): string {
  const labels = hostname.toLowerCase().split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = labels.slice(-2).join(".");
  return labels.slice(MULTI_PART_SUFFIXES.has(lastTwo) ? -3 : -2).join(".");
}

/** No credentials for the database or storage, and none that let the proxy act as the runner. */
const envSchema = z.object({
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65_535).default(3002),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  REDIS_URL: z.string().min(1),
  INTERNAL_API_URL: z.url(),
  /** What Prometheus sends. Without one, nothing listens for it. */
  METRICS_TOKEN: z.union([z.literal(""), z.string().min(32)]).default(""),
  /** Never publish it. */
  METRICS_PORT: z.coerce.number().int().min(0).max(65_535).default(9464),
  /** Where traces go. Without one there are none. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.union([z.literal(""), z.url()]).default(""),
  /** The share of requests that are traced. */
  TRACE_SAMPLE_RATIO: z.coerce.number().min(0).max(1).default(1),
  /** Can only report activity. */
  PREVIEW_API_TOKEN: z.string().min(32),
  /** Must be the same for the API and the proxy. */
  PREVIEW_SECRET: z.string().min(32),
  /** What browsers see: previews are on subdomains of this. */
  PREVIEW_URL: z
    .url({ protocol: /^https?$/ })
    .refine((value) => URL.parse(value)?.origin === value, "Must be an origin, with no path"),
  /** The same for published apps, which everybody may open. */
  SITES_URL: z
    .url({ protocol: /^https?$/ })
    .refine((value) => URL.parse(value)?.origin === value, "Must be an origin, with no path"),
}).superRefine((env, context) => {
  const preview = URL.parse(env.PREVIEW_URL);
  const sites = URL.parse(env.SITES_URL);
  if (!preview || !sites) return;
  const refuse = (message: string) => {
    context.addIssue({ code: "custom", path: ["SITES_URL"], message });
  };
  if (preview.origin === sites.origin) {
    refuse("Must differ from PREVIEW_URL");
  } else if (preview.hostname.toLowerCase() === sites.hostname.toLowerCase()) {
    refuse("Must use a different hostname from PREVIEW_URL");
  } else if (
    !isLocalHost(preview.hostname) &&
    !isLocalHost(sites.hostname) &&
    registrableDomain(preview.hostname) === registrableDomain(sites.hostname)
  ) {
    refuse("Must use a separate registrable domain (eTLD+1) from PREVIEW_URL");
  }
});

export interface Config {
  host: string;
  port: number;
  logLevel: string;
  redisUrl: string;
  api: { url: string; token: string };
  secret: string;
  baseUrl: string;
  sitesUrl: string;
  telemetry: { metricsToken: string; metricsPort: number; otlpEndpoint: string; sampleRatio: number };
}

/** Throws an error that names every invalid variable, but never its value. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  const { data } = parsed;
  return {
    host: data.HOST,
    port: data.PORT,
    logLevel: data.LOG_LEVEL,
    redisUrl: data.REDIS_URL,
    api: { url: data.INTERNAL_API_URL, token: data.PREVIEW_API_TOKEN },
    secret: data.PREVIEW_SECRET,
    baseUrl: data.PREVIEW_URL,
    sitesUrl: data.SITES_URL,
    telemetry: {
      metricsToken: data.METRICS_TOKEN,
      metricsPort: data.METRICS_PORT,
      otlpEndpoint: data.OTEL_EXPORTER_OTLP_ENDPOINT,
      sampleRatio: data.TRACE_SAMPLE_RATIO,
    },
  };
}
