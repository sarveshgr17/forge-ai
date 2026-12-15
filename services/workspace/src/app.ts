import type { S3Client } from "@aws-sdk/client-s3";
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
import type { Redis } from "ioredis";
import { createAccountClient } from "./account-client.js";
import type { WorkspaceDb } from "./db/index.js";
import { registerFileRoutes } from "./routes/files.js";
import { registerInternalRoutes } from "./routes/internal.js";
import { registerMemberRoutes } from "./routes/members.js";
import { registerProjectRoutes } from "./routes/projects.js";

export interface WorkspaceDeps {
  checkPostgres: HealthCheckFn;
  checkRedis: HealthCheckFn;
  checkMinio: HealthCheckFn;
  db?: WorkspaceDb;
  redis?: Redis;
  s3?: S3Client;
  s3Bucket?: string;
  accountUrl?: string;
  now?: () => Date;
  logLevel?: string;
}

export function buildApp(deps: WorkspaceDeps) {
  const app = Fastify({
    logger: createLoggerOptions(deps.logLevel ?? "info", "workspace"),
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.register(requestIdPlugin);
  app.register(authPlugin);
  registerErrorHandlers(app);
  registerHealthRoutes(app, "workspace", {
    postgres: deps.checkPostgres,
    redis: deps.checkRedis,
    minio: deps.checkMinio,
  });

  if (deps.db && deps.redis && deps.s3 && deps.s3Bucket && deps.accountUrl) {
    const now = deps.now ?? (() => new Date());
    const storage = { db: deps.db, s3: deps.s3, bucket: deps.s3Bucket };
    const account = createAccountClient(deps.accountUrl, deps.redis);

    registerProjectRoutes(app, { db: deps.db, account, storage, now });
    registerMemberRoutes(app, { db: deps.db, account, now });
    registerFileRoutes(app, { db: deps.db, storage, now });
    registerInternalRoutes(app, { db: deps.db, storage, now });
  }

  return app;
}
