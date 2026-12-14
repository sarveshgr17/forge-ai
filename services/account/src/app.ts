import {
  createLoggerOptions,
  registerErrorHandlers,
  registerHealthRoutes,
  requestIdPlugin,
  type HealthCheckFn,
} from "@forge/common/server";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";

export interface AccountDeps {
  checkPostgres: HealthCheckFn;
  logLevel?: string;
}

export function buildApp(deps: AccountDeps) {
  const app = Fastify({
    logger: createLoggerOptions(deps.logLevel ?? "info", "account"),
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.register(requestIdPlugin);
  registerErrorHandlers(app);
  registerHealthRoutes(app, "account", {
    postgres: deps.checkPostgres,
  });

  return app;
}
