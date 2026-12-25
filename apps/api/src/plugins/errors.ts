import { DomainError } from "@forge/shared";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";

function toDomainError(error: unknown): DomainError {
  if (error instanceof DomainError) return error;
  if (error instanceof ZodError) {
    const message = error.issues
      .map((issue) => [issue.path.join("."), issue.message].filter(Boolean).join(": "))
      .join("; ");
    return new DomainError("VALIDATION_FAILED", message, { cause: error });
  }
  return new DomainError("INTERNAL", "Something went wrong", { cause: error });
}

/** Fastify's own 4xx errors: malformed JSON, an oversized body, an unsupported media type. */
function isClientError(error: unknown): error is FastifyError & { statusCode: number } {
  if (!(error instanceof Error) || !("code" in error) || !("statusCode" in error)) return false;
  const { code, statusCode } = error;
  return (
    typeof code === "string" &&
    code.startsWith("FST_") &&
    typeof statusCode === "number" &&
    statusCode >= 400 &&
    statusCode < 500
  );
}

export function handleError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
  if (isClientError(error)) {
    const { message } = error;
    void reply.code(error.statusCode).send(new DomainError("VALIDATION_FAILED", message).toJSON());
    return;
  }
  const domainError = toDomainError(error);
  if (domainError.status >= 500) request.log.error({ err: error }, "Request failed");
  void reply.code(domainError.status).send(domainError.toJSON());
}

export function registerErrors(app: FastifyInstance): void {
  app.setErrorHandler(handleError);
  app.setNotFoundHandler(() => {
    throw new DomainError("NOT_FOUND", "Not found");
  });
}
