import { z } from "zod";

export const ERROR_CODES = [
  "VALIDATION_FAILED",
  "INVALID_PATH",
  "UNAUTHENTICATED",
  "INVALID_CREDENTIALS",
  "FORBIDDEN",
  "EMAIL_NOT_VERIFIED",
  "NOT_FOUND",
  "EMAIL_TAKEN",
  "ALREADY_MEMBER",
  "LAST_OWNER",
  "STALE_SNAPSHOT",
  "GENERATION_IN_PROGRESS",
  "SANDBOX_LIMIT_REACHED",
  "ALREADY_SUBSCRIBED",
  "LIMIT_REACHED",
  "RATE_LIMITED",
  "QUOTA_EXCEEDED",
  "INTERNAL",
  "DEPLOY_FAILED",
  "AI_PROVIDER_FAILED",
  "SERVICE_UNAVAILABLE",
] as const;

export const errorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  INVALID_PATH: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  FORBIDDEN: 403,
  EMAIL_NOT_VERIFIED: 403,
  NOT_FOUND: 404,
  EMAIL_TAKEN: 409,
  ALREADY_MEMBER: 409,
  LAST_OWNER: 409,
  STALE_SNAPSHOT: 409,
  GENERATION_IN_PROGRESS: 409,
  SANDBOX_LIMIT_REACHED: 409,
  ALREADY_SUBSCRIBED: 409,
  LIMIT_REACHED: 409,
  RATE_LIMITED: 429,
  QUOTA_EXCEEDED: 429,
  INTERNAL: 500,
  DEPLOY_FAILED: 500,
  AI_PROVIDER_FAILED: 502,
  SERVICE_UNAVAILABLE: 503,
};

/** What a client is told about a failure, in HTTP bodies and in SSE events. */
export const errorDetailSchema = z.object({ code: errorCodeSchema, message: z.string() });

export const errorResponseSchema = z.object({ error: errorDetailSchema });
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

/** An expected failure. The message is shown to the user; put internals in `cause`. */
export class DomainError extends Error {
  override readonly name = "DomainError";
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }

  get status(): number {
    return ERROR_STATUS[this.code];
  }

  toJSON(): ErrorResponse {
    return { error: { code: this.code, message: this.message } };
  }
}
