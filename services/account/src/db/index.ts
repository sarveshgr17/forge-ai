import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Pool } from "pg";
import * as schema from "./schema.js";

export function createDb(pool: Pool) {
  return drizzle(pool, { schema });
}

export type AccountDb = ReturnType<typeof createDb>;

const migrationsFolder = fileURLToPath(new URL("../../src/db/migrations", import.meta.url));

/**
 * Runs all pending account_db migrations, including seeding FREE and PRO plans.
 */
export async function runMigrations(pool: Pool): Promise<void> {
  await migrate(drizzle(pool), { migrationsFolder });
}
