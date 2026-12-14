import {
  createLoggerOptions,
  registerErrorHandlers,
  registerHealthRoutes,
  requestIdPlugin,
  type HealthCheckFn,
} from "@forge/common/server";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";

export interface IntelligenceDeps {
  checkPostgres: HealthCheckFn;
  checkRedis: HealthCheckFn;
  logLevel?: string;
}

export function buildApp(deps: IntelligenceDeps) {
  const app = Fastify({
    logger: createLoggerOptions(deps.logLevel ?? "info", "intelligence"),
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.register(requestIdPlugin);
  registerErrorHandlers(app);
  registerHealthRoutes(app, "intelligence", {
    postgres: deps.checkPostgres,
    redis: deps.checkRedis,
  });

  return app;
}
