import { loadEnv } from "@forge/common/server";
import { z } from "zod";

export const gatewayEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  ACCOUNT_URL: z.string().url(),
  WORKSPACE_URL: z.string().url(),
  INTELLIGENCE_URL: z.string().url(),
  WEB_ORIGIN: z.string().min(1),
});

export type GatewayEnv = z.infer<typeof gatewayEnvSchema>;

export function loadGatewayEnv(
  envSource: Record<string, string | undefined> = process.env,
): GatewayEnv {
  return loadEnv(gatewayEnvSchema, envSource);
}
