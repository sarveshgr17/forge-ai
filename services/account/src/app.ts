import type { Writable } from "node:stream";
import {
  authPlugin,
  createLoggerOptions,
  registerErrorHandlers,
  registerHealthRoutes,
  requestIdPlugin,
  type HealthCheckFn,
} from "@forge/common/server";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import type { AccountDb } from "./db/index.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerInternalRoutes } from "./routes/internal.js";

export interface AccountDeps {
  checkPostgres: HealthCheckFn;
  db?: AccountDb;
  jwtSecret: string;
  logLevel?: string;
  logDestination?: Writable;
}

export function buildApp(deps: AccountDeps) {
  const loggerConfig = createLoggerOptions(deps.logLevel ?? "info", "account");
  const app = Fastify({
    logger: deps.logDestination
      ? { ...loggerConfig, stream: deps.logDestination }
      : loggerConfig,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.register(requestIdPlugin);
  app.register(authPlugin, {
    publicRoutes: [
      { method: "POST", path: "/auth/signup" },
      { method: "POST", path: "/auth/login" },
    ],
  });
  registerErrorHandlers(app);
  registerHealthRoutes(app, "account", {
    postgres: deps.checkPostgres,
  });

  if (deps.db) {
    registerAuthRoutes(app, deps.db, deps.jwtSecret);
    registerInternalRoutes(app, deps.db);
  }

  return app;
}
