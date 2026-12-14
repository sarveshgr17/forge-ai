import type { FastifyError, FastifyInstance } from "fastify";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";
import { ZodError } from "zod";
import { AppError, type ErrorResponse } from "./errors.js";

function formatValidationMessage(err: unknown): string {
  if (hasZodFastifySchemaValidationErrors(err)) {
    const first = err.validation[0];
    if (first) {
      const path = first.instancePath ? first.instancePath.replace(/^\//, "").replaceAll("/", ".") : "";
      const msg = first.message ?? "Invalid value";
      return path ? `${path}: ${msg}` : msg;
    }
  }

  if (err instanceof ZodError) {
    const first = err.issues[0];
    if (first) {
      const path = first.path.join(".");
      return path ? `${path}: ${first.message}` : first.message;
    }
  }

  const fastifyErr = err as FastifyError | undefined;
  if (fastifyErr?.validation && fastifyErr.validation.length > 0) {
    const first = fastifyErr.validation[0];
    if (first) {
      const path = first.instancePath ? first.instancePath.replace(/^\//, "").replaceAll("/", ".") : "";
      const msg = first.message ?? "Invalid value";
      return path ? `${path}: ${msg}` : msg;
    }
  }

  return "Validation failed";
}

/**
 * Registers the shared §6.2 error and 404 handlers on a Fastify instance (FND-4).
 */
export function registerErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    const body: ErrorResponse = {
      status: 404,
      error: "NOT_FOUND",
      message: `Route ${request.method} ${request.url.split("?")[0]} not found`,
    };
    return reply.status(404).send(body);
  });

  app.setErrorHandler((err, request, reply) => {
    if (err instanceof AppError) {
      const body: ErrorResponse = {
        status: err.status,
        error: err.code,
        message: err.message,
      };
      return reply.status(err.status).send(body);
    }

    if (
      err instanceof ZodError ||
      hasZodFastifySchemaValidationErrors(err) ||
      Boolean((err as FastifyError | undefined)?.validation) ||
      (err as FastifyError | undefined)?.statusCode === 400
    ) {
      const body: ErrorResponse = {
        status: 400,
        error: "VALIDATION_FAILED",
        message: formatValidationMessage(err),
      };
      return reply.status(400).send(body);
    }

    request.log.error({ err }, "Unhandled error");
    const body: ErrorResponse = {
      status: 500,
      error: "INTERNAL",
      message: "Internal server error",
    };
    return reply.status(500).send(body);
  });
}
