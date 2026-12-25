import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig(process.env);
const app = await buildApp(config);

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

await app.listen({ host: config.host, port: config.port });
