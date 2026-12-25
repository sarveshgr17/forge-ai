import { join } from "node:path";
import { config } from "dotenv";
import { defineConfig, env } from "prisma/config";

// The only .env is at the repo root, but Prisma runs from apps/api.
config({ path: join(import.meta.dirname, "../../.env"), quiet: true });

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: { url: env("DATABASE_URL") },
});
