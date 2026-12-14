import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { AppError, ERROR_STATUS, ErrorResponseSchema } from "../src/index.js";
import { registerErrorHandlers } from "../src/server.js";

describe("error handling", () => {
  test("FND-4 invalid request body returns 400 VALIDATION_FAILED in shared error shape", async () => {
    const app = Fastify().withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    registerErrorHandlers(app);

    app.post(
      "/items",
      {
        schema: {
          body: z.object({
            name: z.string().min(3),
          }),
        },
      },
      async () => ({ ok: true }),
    );

    const res = await app.inject({
      method: "POST",
      url: "/items",
      payload: { name: "a" },
    });

    expect(res.statusCode).toBe(400);
    const body = ErrorResponseSchema.parse(res.json());
    expect(body.status).toBe(400);
    expect(body.error).toBe("VALIDATION_FAILED");
    expect(body.message).toContain("name");
  });

  test("FND-4 unknown route returns 404 NOT_FOUND in shared error shape", async () => {
    const app = Fastify();
    registerErrorHandlers(app);

    const res = await app.inject({
      method: "GET",
      url: "/does-not-exist",
    });

    expect(res.statusCode).toBe(404);
    const body = ErrorResponseSchema.parse(res.json());
    expect(body).toEqual({
      status: 404,
      error: "NOT_FOUND",
      message: "Route GET /does-not-exist not found",
    });
  });

  test("§6.2 errorHandler maps AppError and hides stack on unexpected errors", async () => {
    const app = Fastify();
    registerErrorHandlers(app);

    app.get("/app-err", async () => {
      throw new AppError(ERROR_STATUS.PROJECT_NOT_FOUND, "PROJECT_NOT_FOUND", "Project 42 not found");
    });
    app.get("/boom", async () => {
      throw new Error("secret db password leaked");
    });

    const appErrRes = await app.inject({ method: "GET", url: "/app-err" });
    expect(appErrRes.statusCode).toBe(404);
    expect(appErrRes.json()).toEqual({
      status: 404,
      error: "PROJECT_NOT_FOUND",
      message: "Project 42 not found",
    });

    const boomRes = await app.inject({ method: "GET", url: "/boom" });
    expect(boomRes.statusCode).toBe(500);
    const boomBody = ErrorResponseSchema.parse(boomRes.json());
    expect(boomBody.status).toBe(500);
    expect(boomBody.error).toBe("INTERNAL");
    expect(boomBody.message).not.toContain("secret db password leaked");
    expect(JSON.stringify(boomBody)).not.toContain("at ");
  });
});
