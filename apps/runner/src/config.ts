import { z } from "zod";

/** There is nothing here for the database or object storage, and there must not be. */
const envSchema = z.object({
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  INTERNAL_API_URL: z.url(),
  INTERNAL_API_TOKEN: z.string().min(32),
  REDIS_URL: z.string().min(1),
  /** Must be the same for the API and the runner. */
  QUEUE_PREFIX: z.string().min(1).default("forge:jobs"),
  /** The socket proxy, never the socket itself. */
  DOCKER_API_URL: z.url({ protocol: /^http$/ }).default("http://docker-socket-proxy:2375"),
  /** How many deploys run at once. */
  RUNNER_CONCURRENCY: z.coerce.number().int().positive().default(2),
});

export interface Config {
  logLevel: string;
  api: { url: string; token: string };
  redisUrl: string;
  queuePrefix: string;
  dockerApiUrl: URL;
  concurrency: number;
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
    dockerApiUrl: new URL(data.DOCKER_API_URL),
    concurrency: data.RUNNER_CONCURRENCY,
  };
}
