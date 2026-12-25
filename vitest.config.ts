import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Same overrides that Docker Compose reads, so custom ports work in tests too.
if (existsSync(".env")) process.loadEnvFile(".env");

export default defineConfig({
  test: {
    projects: [
      "packages/*",
      "apps/api",
      "apps/preview-proxy",
      "apps/runner",
      "apps/web",
      {
        test: {
          name: "infra",
          include: ["tests/infra/**/*.test.ts"],
          globalSetup: ["tests/infra/setup.ts"],
        },
      },
    ],
  },
});
