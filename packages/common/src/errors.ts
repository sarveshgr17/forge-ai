import { z } from "zod";
import { ErrorCodeSchema, type ErrorCode } from "./enums.js";

export const ERROR_STATUS: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  INVALID_PATH: 400,
  FILE_TOO_LARGE: 413,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  FORBIDDEN: 403,
  PROJECT_LIMIT_REACHED: 403,
  PROJECT_NOT_FOUND: 404,
  FILE_NOT_FOUND: 404,
  USER_NOT_FOUND: 404,
  NOT_FOUND: 404,
  EMAIL_TAKEN: 409,
  ALREADY_MEMBER: 409,
  CANNOT_CHANGE_OWNER: 409,
  USAGE_LIMIT_REACHED: 429,
  RATE_LIMITED: 429,
  NO_RUNNER_CAPACITY: 503,
  UPSTREAM_UNAVAILABLE: 502,
  INTERNAL: 500,
};

export const ErrorResponseSchema = z.object({
  status: z.number().int(),
  error: ErrorCodeSchema,
  message: z.string(),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;

  constructor(status: number, code: ErrorCode, message: string) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
  }
}
