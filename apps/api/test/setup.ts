import pg from "pg";
import { prismaCli } from "./prisma-cli.ts";
import { adminDatabaseUrl, testDatabaseName } from "./services.ts";

export async function setup(): Promise<void> {
  const client = new pg.Client({ connectionString: adminDatabaseUrl });
  try {
    await client.connect();
  } catch (cause) {
    throw new Error("Postgres is not reachable. Run: docker compose up -d --wait", { cause });
  }
  try {
    await client.query(`CREATE DATABASE ${pg.escapeIdentifier(testDatabaseName)}`);
  } catch (error) {
    // Already there, possibly created by a test run going on at the same time.
    const code = error instanceof pg.DatabaseError ? error.code : undefined;
    if (code !== "42P04" && code !== "23505") throw error;
  } finally {
    await client.end();
  }
  await prismaCli("migrate", "deploy");
}
