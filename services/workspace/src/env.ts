import { loadEnv } from "@forge/common/server";
import { z } from "zod";

export const workspaceEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3002),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  S3_ENDPOINT: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET: z.string().min(1).default("projects"),
  ACCOUNT_URL: z.string().url(),
});

export type WorkspaceEnv = z.infer<typeof workspaceEnvSchema>;

export function loadWorkspaceEnv(
  envSource: Record<string, string | undefined> = process.env,
): WorkspaceEnv {
  return loadEnv(workspaceEnvSchema, envSource);
}
