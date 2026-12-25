import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

const envFile = join(import.meta.dirname, "../../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  test: {
    name: "api",
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/setup.ts"],
    testTimeout: 15_000,
    // One per core starves a small machine for seconds, and then transactions time out.
    maxWorkers: 6,
    sequence: { groupOrder: 1 }, // after the small projects
  },
});
