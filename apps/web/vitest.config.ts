import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    name: "web",
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["test/setup.ts"],
    maxWorkers: 6, // as for the API
    sequence: { groupOrder: 3 }, // alone, because Vitest wants one limit per group
    testTimeout: 15_000,
  },
});
