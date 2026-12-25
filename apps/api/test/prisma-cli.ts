import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { testDatabaseUrl } from "./services.ts";

const run = promisify(execFile);

/** Runs the pinned Prisma CLI against the test database. Rejects on a non-zero exit. */
export async function prismaCli(...args: string[]): Promise<string> {
  const { stdout } = await run("pnpm", ["exec", "prisma", ...args], {
    cwd: join(import.meta.dirname, ".."),
    env: { ...process.env, DATABASE_URL: testDatabaseUrl },
  });
  return stdout;
}
