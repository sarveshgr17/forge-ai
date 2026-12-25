import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { buildInternalServer } from "./internal/server.ts";

const config = loadConfig(process.env);
const app = await buildApp(config);
const internal = await buildInternalServer(app, config);

function shutDown(signal: NodeJS.Signals): void {
  app.log.info({ signal }, "Shutting down");
  // Finishes requests in progress, then closes Postgres and Redis.
  app.close().catch((error: unknown) => {
    app.log.error({ err: error }, "Shutdown failed");
    process.exitCode = 1;
  });
}
process.once("SIGTERM", shutDown);
process.once("SIGINT", shutDown);

await internal.listen({ host: config.internal.host, port: config.internal.port });
await app.listen({ host: config.host, port: config.port });
