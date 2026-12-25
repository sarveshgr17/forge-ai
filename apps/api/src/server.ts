import { collectProcessMetrics, startTracing } from "@forge/telemetry";
import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { buildInternalServer } from "./internal/server.ts";

/** Longer than draining takes, and shorter than the 30 seconds after which we are killed. */
const SHUTDOWN_TIMEOUT_MS = 25_000;

const config = loadConfig(process.env);
const { otlpEndpoint: endpoint, sampleRatio } = config.telemetry;
const tracing = startTracing("forge-api", { endpoint, sampleRatio });
const app = await buildApp(config);
const internal = await buildInternalServer(app, config);
collectProcessMetrics(app.metrics.registry);

function shutDown(signal: NodeJS.Signals): void {
  app.log.info({ signal }, "Shutting down");
  setTimeout(() => {
    app.log.fatal("Shutting down took too long");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
  // Ends streams, finishes requests in progress, then closes Postgres and Redis.
  app
    .close()
    .catch((error: unknown) => {
      app.log.error({ err: error }, "Shutdown failed");
      process.exitCode = 1;
    })
    .finally(async () => {
      await tracing.shutdown();
      process.exit(); // whatever timers a library may have left
    });
}
process.once("SIGTERM", shutDown);
process.once("SIGINT", shutDown);

await internal.listen({ host: config.internal.host, port: config.internal.port });
await app.listen({ host: config.host, port: config.port });
