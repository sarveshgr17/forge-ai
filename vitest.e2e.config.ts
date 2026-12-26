import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Same overrides that Docker Compose reads, so custom ports work in tests too.
if (existsSync(".env")) process.loadEnvFile(".env");

/** Runs against the containers of docker-compose.yml: `pnpm test:e2e deploy`. */
export default defineConfig({
  test: {
    name: "e2e",
    include: ["e2e/**/*.e2e.ts"],
    globalSetup: ["e2e/setup.ts"],
    setupFiles: ["e2e/limits.ts"],
    fileParallelism: false, // resilience.e2e.ts kills the runner that they all use
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
