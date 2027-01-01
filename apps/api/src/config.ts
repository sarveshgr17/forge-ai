import { createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import type { MailConfig } from "./lib/mailer.ts";
import type { S3Config } from "./lib/s3.ts";
import type { AiConfig } from "./modules/ai/model.ts";
import type { StripeConfig } from "./modules/billing/stripe.ts";
import type { PreviewConfig } from "./modules/projects/preview-ticket.ts";
import type { SandboxSettings } from "./modules/projects/sandboxes.ts";

function parseEd25519Key(value: string, context: z.RefinementCtx<string>): KeyObject {
  try {
    const key = createPrivateKey({
      key: Buffer.from(value, "base64"),
      format: "der",
      type: "pkcs8",
    });
    if (key.asymmetricKeyType === "ed25519") return key;
  } catch {
    // Reported below, without the key material.
  }
  context.addIssue({
    code: "custom",
    message: "Must be a base64 PKCS#8 Ed25519 key. Create one with: node scripts/generate-keys.ts",
  });
  return z.NEVER;
}

const STRIPE_KEYS = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRO_PRICE_ID"] as const;

const DRAIN_TIMEOUT_MS = 10_000;

const isOrigin = (value: string) => URL.parse(value)?.origin === value;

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

const envSchema = z.object({
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65_535).default(3000),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  DATABASE_URL: z.string().min(1),
  /** Connections of each API instance. Requests queue for them under load. */
  DATABASE_POOL_SIZE: z.coerce.number().int().positive().default(10),
  REDIS_URL: z.string().min(1),
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1).default("us-east-1"),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  WEB_ORIGIN: z
    .url()
    .refine(isOrigin, "Must be an origin, with no path"),
  /** Comma-separated proxy addresses or CIDRs whose X-Forwarded-For is believed. */
  TRUST_PROXY: z.string().default(""),
  JWT_PRIVATE_KEY: z.string().transform(parseEd25519Key),
  JWT_ISSUER: z.string().min(1).default("forge-api"),
  JWT_AUDIENCE: z.string().min(1).default("forge-web"),
  /** Without one the API still runs, but chat answers 503. */
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().default(""),
  /** Only for a stand-in, such as scripts/fake-gemini.ts. Empty means Google. */
  GOOGLE_GENERATIVE_AI_BASE_URL: z.union([z.literal(""), z.url()]).default(""),
  /** A step of the model that sends nothing for this long starts over, with more time. */
  AI_SILENCE_SECONDS: z.coerce.number().positive().default(60),
  AI_MODEL: z.string().min(1).max(100).default("gemini-3.8-flash"),
  /** A second listener, for apps/runner and apps/preview-proxy. Never publish its port. */
  INTERNAL_HOST: z.string().min(1).default("127.0.0.1"),
  INTERNAL_PORT: z.coerce.number().int().min(0).max(65_535).default(3001),
  INTERNAL_API_TOKEN: z.string().min(32),
  /** What Prometheus sends to the internal listener. Without one there is no /metrics. */
  METRICS_TOKEN: z.union([z.literal(""), z.string().min(32)]).default(""),
  /** Where traces go, such as http://otel-collector:4318. Without one there are none. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.union([z.literal(""), z.url()]).default(""),
  /** The share of requests that are traced. */
  TRACE_SAMPLE_RATIO: z.coerce.number().min(0).max(1).default(1),
  /** The preview proxy's own token. It can only report activity. */
  PREVIEW_API_TOKEN: z.string().min(32),
  /** Signs preview tickets. Must be the same for the API and the preview proxy. */
  PREVIEW_SECRET: z.string().min(32),
  /** Previews are on subdomains of this. In production, not on the web app's domain. */
  PREVIEW_URL: z
    .url({ protocol: /^https?$/ })
    .refine(isOrigin, "Must be an origin, with no path"),
  /** Published apps are on subdomains of this. In production, on a domain of their own. */
  SITES_URL: z
    .url({ protocol: /^https?$/ })
    .refine(isOrigin, "Must be an origin, with no path"),
  /** Without payments nobody can change plans. Unless this is set, the keys are needed. */
  STRIPE_DISABLED: z.enum(["true", "false"]).default("false"),
  STRIPE_SECRET_KEY: z.string().default(""),
  STRIPE_WEBHOOK_SECRET: z.string().default(""),
  STRIPE_PRO_PRICE_ID: z.string().default(""),
  /** Without email, addresses are not verified. Unless this is set, both others are needed. */
  EMAIL_DISABLED: z.enum(["true", "false"]).default("false"),
  /** Such as smtps://user:password@smtp.example.com:465. */
  SMTP_URL: z.union([z.literal(""), z.url({ protocol: /^smtps?$/ })]).default(""),
  /** Such as "Forge.ai <hello@example.com>". */
  EMAIL_FROM: z.string().default(""),
  /** Must be the same for the API and the runner. */
  QUEUE_PREFIX: z.string().min(1).default("forge:jobs"),
  /** What the runner uses. Only recorded here. */
  SANDBOX_PROVIDER: z.enum(["DOCKER", "K8S"]).default("DOCKER"),
  SANDBOX_MAX_PER_USER: z.coerce.number().int().positive().default(2),
  SANDBOX_IDLE_TTL_MINUTES: z.coerce.number().positive().default(30),
  /** A sandbox ends after this long, however busy it is. */
  SANDBOX_MAX_LIFETIME_MINUTES: z.coerce.number().positive().default(240),
  /** How long a message that thinks waits for the runner to build the app. */
  CHECK_TIMEOUT_SECONDS: z.coerce.number().positive().default(120),
}).superRefine((env, context) => {
  const refuse = (name: keyof typeof env, message: string) => {
    context.addIssue({ code: "custom", path: [name], message });
  };
  if (env.PREVIEW_API_TOKEN === env.INTERNAL_API_TOKEN) {
    refuse("PREVIEW_API_TOKEN", "Must differ from the runner's token");
  }
  if ([env.INTERNAL_API_TOKEN, env.PREVIEW_API_TOKEN].includes(env.METRICS_TOKEN)) {
    refuse("METRICS_TOKEN", "Must differ from the other tokens");
  }
  const origins = [
    ["WEB_ORIGIN", env.WEB_ORIGIN],
    ["PREVIEW_URL", env.PREVIEW_URL],
    ["SITES_URL", env.SITES_URL],
  ] as const;
  for (let i = 0; i < origins.length; i++) {
    const first = origins[i];
    if (!first) continue;
    for (let j = i + 1; j < origins.length; j++) {
      const second = origins[j];
      if (!second) continue;
      const [nameA, urlA] = first;
      const [nameB, urlB] = second;
      const parsedA = URL.parse(urlA);
      const parsedB = URL.parse(urlB);
      if (!parsedA || !parsedB) continue;
      if (parsedA.origin === parsedB.origin) {
        refuse(nameB, `Must differ from ${nameA}`);
      } else if (parsedA.hostname.toLowerCase() === parsedB.hostname.toLowerCase()) {
        refuse(nameB, `Must use a different hostname from ${nameA}`);
      } else if (
        !isLocalHost(parsedA.hostname) &&
        !isLocalHost(parsedB.hostname) &&
        registrableDomain(parsedA.hostname) === registrableDomain(parsedB.hostname)
      ) {
        refuse(nameB, `Must use a separate registrable domain (eTLD+1) from ${nameA}`);
      }
    }
  }
  if (env.EMAIL_DISABLED === "false") {
    for (const name of ["SMTP_URL", "EMAIL_FROM"] as const) {
      if (env[name] === "") refuse(name, "Needed, unless EMAIL_DISABLED=true");
    }
  }
  if (env.STRIPE_DISABLED === "true") return;
  for (const name of STRIPE_KEYS) {
    if (env[name] === "") refuse(name, "Needed, unless STRIPE_DISABLED=true");
  }
});

export interface Config {
  host: string;
  port: number;
  logLevel: string;
  databaseUrl: string;
  databasePoolSize: number;
  redisUrl: string;
  s3: S3Config;
  webOrigin: string;
  trustProxy: string | false;
  jwt: { privateKey: KeyObject; publicKey: KeyObject; issuer: string; audience: string };
  ai: AiConfig;
  internal: { host: string; port: number; token: string; previewToken: string };
  telemetry: { metricsToken: string; otlpEndpoint: string; sampleRatio: number };
  /** How long requests in progress may take when the server closes. */
  drainTimeoutMs: number;
  preview: PreviewConfig;
  sitesUrl: string;
  /** Null when payments are switched off. */
  stripe: StripeConfig | null;
  /** Null when this server sends no email. */
  mail: MailConfig | null;
  queuePrefix: string;
  sandbox: SandboxSettings;
  checkTimeoutMs: number;
  aiSilenceMs: number;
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
    databaseUrl: data.DATABASE_URL,
    databasePoolSize: data.DATABASE_POOL_SIZE,
    redisUrl: data.REDIS_URL,
    s3: {
      endpoint: data.S3_ENDPOINT,
      region: data.S3_REGION,
      bucket: data.S3_BUCKET,
      accessKeyId: data.S3_ACCESS_KEY_ID,
      secretAccessKey: data.S3_SECRET_ACCESS_KEY,
    },
    webOrigin: data.WEB_ORIGIN,
    trustProxy: data.TRUST_PROXY === "" ? false : data.TRUST_PROXY,
    jwt: {
      privateKey: data.JWT_PRIVATE_KEY,
      publicKey: createPublicKey(data.JWT_PRIVATE_KEY),
      issuer: data.JWT_ISSUER,
      audience: data.JWT_AUDIENCE,
    },
    ai: {
      apiKey: data.GOOGLE_GENERATIVE_AI_API_KEY,
      model: data.AI_MODEL,
      baseUrl: data.GOOGLE_GENERATIVE_AI_BASE_URL,
    },
    internal: {
      host: data.INTERNAL_HOST,
      port: data.INTERNAL_PORT,
      token: data.INTERNAL_API_TOKEN,
      previewToken: data.PREVIEW_API_TOKEN,
    },
    telemetry: {
      metricsToken: data.METRICS_TOKEN,
      otlpEndpoint: data.OTEL_EXPORTER_OTLP_ENDPOINT,
      sampleRatio: data.TRACE_SAMPLE_RATIO,
    },
    drainTimeoutMs: DRAIN_TIMEOUT_MS,
    preview: { url: data.PREVIEW_URL, secret: data.PREVIEW_SECRET },
    sitesUrl: data.SITES_URL,
    stripe:
      data.STRIPE_DISABLED === "true"
        ? null
        : {
            secretKey: data.STRIPE_SECRET_KEY,
            webhookSecret: data.STRIPE_WEBHOOK_SECRET,
            proPriceId: data.STRIPE_PRO_PRICE_ID,
          },
    mail: data.EMAIL_DISABLED === "true" ? null : { smtpUrl: data.SMTP_URL, from: data.EMAIL_FROM },
    queuePrefix: data.QUEUE_PREFIX,
    sandbox: {
      provider: data.SANDBOX_PROVIDER,
      maxPerUser: data.SANDBOX_MAX_PER_USER,
      idleTtlMs: data.SANDBOX_IDLE_TTL_MINUTES * 60_000,
      maxLifetimeMs: data.SANDBOX_MAX_LIFETIME_MINUTES * 60_000,
    },
    checkTimeoutMs: data.CHECK_TIMEOUT_SECONDS * 1000,
    aiSilenceMs: data.AI_SILENCE_SECONDS * 1000,
  };
}
