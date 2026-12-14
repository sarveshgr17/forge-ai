import {
  createLoggerOptions,
  registerErrorHandlers,
  registerHealthRoutes,
  requestIdPlugin,
  type HealthCheckFn,
} from "@forge/common/server";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";

export interface WorkspaceDeps {
  checkPostgres: HealthCheckFn;
  checkRedis: HealthCheckFn;
  checkMinio: HealthCheckFn;
  logLevel?: string;
}

export function buildApp(deps: WorkspaceDeps) {
  const app = Fastify({
    logger: createLoggerOptions(deps.logLevel ?? "info", "workspace"),
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.register(requestIdPlugin);
  registerErrorHandlers(app);
  registerHealthRoutes(app, "workspace", {
    postgres: deps.checkPostgres,
    redis: deps.checkRedis,
    minio: deps.checkMinio,
  });

  return app;
}
