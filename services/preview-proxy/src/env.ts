import { loadEnv } from "@forge/common/server";
import { z } from "zod";

export const previewProxyEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3004),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  REDIS_URL: z.string().min(1),
});

export type PreviewProxyEnv = z.infer<typeof previewProxyEnvSchema>;

export function loadPreviewProxyEnv(
  envSource: Record<string, string | undefined> = process.env,
): PreviewProxyEnv {
  return loadEnv(previewProxyEnvSchema, envSource);
}
