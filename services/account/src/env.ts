import { loadEnv } from "@forge/common/server";
import { z } from "zod";

export const accountEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
});

export type AccountEnv = z.infer<typeof accountEnvSchema>;

export function loadAccountEnv(
  envSource: Record<string, string | undefined> = process.env,
): AccountEnv {
  return loadEnv(accountEnvSchema, envSource);
}
