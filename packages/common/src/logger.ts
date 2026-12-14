import type { LoggerOptions } from "pino";

const REDACTED_PATHS = [
  "password",
  "passwordHash",
  "token",
  "authorization",
  "apiKey",
  "OPENROUTER_API_KEY",
  "S3_SECRET_KEY",
  "RUNNER_S3_SECRET_KEY",
  "JWT_SECRET",
  "RAZORPAY_KEY_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  "req.headers.authorization",
  "*.password",
  "*.token",
  "*.apiKey",
];

/**
 * Returns shared Pino logger configuration carrying request ids and secret redaction (§6.4).
 */
export function createLoggerOptions(level = "info", service?: string): LoggerOptions {
  return {
    level,
    ...(service ? { base: { service } } : {}),
    redact: {
      paths: REDACTED_PATHS,
      censor: "[REDACTED]",
    },
  };
}
