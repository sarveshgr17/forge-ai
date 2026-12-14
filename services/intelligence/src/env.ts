import { loadEnv } from "@forge/common/server";
import { z } from "zod";

export const intelligenceEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3003),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
});

export type IntelligenceEnv = z.infer<typeof intelligenceEnvSchema>;

export function loadIntelligenceEnv(
  envSource: Record<string, string | undefined> = process.env,
): IntelligenceEnv {
  return loadEnv(intelligenceEnvSchema, envSource);
}
