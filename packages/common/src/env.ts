import type { z } from "zod";

/**
 * Parses and validates environment variables against a Zod schema.
 * Logs invalid variable names and exits with code 1 on failure (§6.1).
 */
export function loadEnv<T extends z.ZodTypeAny>(
  schema: T,
  envSource: Record<string, string | undefined> = process.env,
): z.infer<T> {
  const result = schema.safeParse(envSource);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    console.error(`Invalid environment configuration: ${details}`);
    process.exit(1);
  }
  return result.data;
}
