import {
  createLoggerOptions,
  registerErrorHandlers,
  registerHealthRoutes,
  requestIdPlugin,
  type HealthCheckFn,
} from "@forge/common/server";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";

export interface GatewayDeps {
  checkRedis: HealthCheckFn;
  logLevel?: string;
}

export function buildApp(deps: GatewayDeps) {
  const app = Fastify({
    logger: createLoggerOptions(deps.logLevel ?? "info", "gateway"),
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.register(requestIdPlugin);
  registerErrorHandlers(app);
  registerHealthRoutes(app, "gateway", {
    redis: deps.checkRedis,
  });

  return app;
}
