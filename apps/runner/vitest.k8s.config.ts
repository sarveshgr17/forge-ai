import { defineConfig } from "vitest/config";

/** Runs against a real cluster with gVisor: `pnpm test:k8s`. See test/k8s-setup.ts. */
export default defineConfig({
  test: {
    name: "k8s",
    include: ["test/**/*.k8s.ts"],
    globalSetup: ["test/k8s-setup.ts"],
    testTimeout: 90_000,
    hookTimeout: 120_000,
    fileParallelism: false, // each sandbox may take 1.5 GB
  },
});
