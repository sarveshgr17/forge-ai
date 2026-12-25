import { CreateBucketCommand, HeadBucketCommand } from "@aws-sdk/client-s3";
import pg from "pg";
import { prismaCli } from "./prisma-cli.ts";
import { testS3Client } from "./s3-client.ts";
import { adminDatabaseUrl, testDatabaseName, testS3Env } from "./services.ts";

async function createBucket(): Promise<void> {
  const s3 = testS3Client();
  const bucket = { Bucket: testS3Env.S3_BUCKET };
  try {
    await s3.send(new HeadBucketCommand(bucket)).catch(() => s3.send(new CreateBucketCommand(bucket)));
  } catch (cause) {
    throw new Error("Object storage is not usable. Run: docker compose up -d --wait", { cause });
  } finally {
    s3.destroy();
  }
}

async function createDatabase(): Promise<void> {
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

export async function setup(): Promise<void> {
  await Promise.all([createDatabase(), createBucket()]);
}
