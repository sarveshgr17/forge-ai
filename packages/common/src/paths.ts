import { AppError } from "./errors.js";

const ALLOWED_CHARS = /^[A-Za-z0-9._\-/@ ]+$/;

/**
 * Normalizes and validates a project-relative file path according to §6.6.
 */
export function normalizePath(input: string): string {
  if (input.includes("\\")) {
    throw new AppError(400, "INVALID_PATH", "Path must not contain backslashes");
  }

  const normalized = input.startsWith("/") ? input.slice(1) : input;

  if (normalized.length < 1 || normalized.length > 200) {
    throw new AppError(400, "INVALID_PATH", "Path must be between 1 and 200 characters");
  }

  if (!ALLOWED_CHARS.test(normalized)) {
    throw new AppError(400, "INVALID_PATH", "Path contains invalid characters");
  }

  const segments = normalized.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new AppError(400, "INVALID_PATH", "Path contains an invalid segment");
    }
  }

  if (
    normalized.startsWith("node_modules/") ||
    normalized.startsWith(".git/") ||
    normalized === ".env" ||
    normalized.startsWith(".env.")
  ) {
    throw new AppError(400, "INVALID_PATH", "Path targets a restricted location");
  }

  return normalized;
}
