import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prismaCli } from "./prisma-cli.ts";
import { testDatabaseUrl } from "./services.ts";

const CHECKS = [
  "ChatMessage_content_check",
  "ChatMessage_seq_check",
  "ChatMessage_snapshot_check",
  "ChatMessage_user_fields_check",
  "ProjectSnapshot_parent_check",
  "ProjectSnapshot_restore_check",
  "ProjectSnapshot_version_check",
  "Project_name_check",
  "RefreshToken_expiresAt_check",
  "RefreshToken_replacedById_check",
  "RefreshToken_tokenHash_check",
  "SandboxSession_ended_check",
  "SandboxSession_slug_check",
  "SnapshotFile_path_check",
  "SnapshotFile_sha256_check",
  "SnapshotFile_sizeBytes_check",
  "UsageLog_charged_check",
  "UsageLog_reserved_check",
  "UsageLog_settled_check",
  "UsageLog_tokens_check",
  "User_email_check",
  "User_name_check",
];

const client = new pg.Client({ connectionString: testDatabaseUrl });
beforeAll(() => client.connect());
afterAll(() => client.end());

const insertUser = (email: string, name = "Ada") =>
  client.query<{ id: string }>(
    `INSERT INTO "User" ("id", "email", "name", "passwordHash", "updatedAt")
     VALUES ($1, $2, $3, 'hash', now()) RETURNING "id"`,
    [randomUUID(), email, name],
  );

describe("CHECK constraints", () => {
  it("all 22 exist and are validated", async () => {
    const { rows } = await client.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'c' AND convalidated AND connamespace = 'public'::regnamespace`,
    );
    expect(rows.map((row) => row.conname).sort()).toEqual([...CHECKS].sort());
  });

  it("refuse a mixed-case email", async () => {
    await expect(insertUser(`Ada-${randomUUID()}@example.com`)).rejects.toMatchObject({
      code: "23514",
      constraint: "User_email_check",
    });
  });

  it("refuse an empty name", async () => {
    await expect(insertUser(`${randomUUID()}@example.com`, "")).rejects.toMatchObject({
      code: "23514",
      constraint: "User_name_check",
    });
  });

  it("refuse a refresh token that is not a SHA-256 hash", async () => {
    const { rows } = await insertUser(`${randomUUID()}@example.com`);
    await expect(
      client.query(
        `INSERT INTO "RefreshToken" ("id", "userId", "familyId", "tokenHash", "expiresAt")
         VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
        [randomUUID(), rows[0]?.id, randomUUID(), "Z".repeat(64)],
      ),
    ).rejects.toMatchObject({ code: "23514", constraint: "RefreshToken_tokenHash_check" });
  });
});

it("the migrated database matches schema.prisma", async () => {
  // --exit-code makes any difference a non-zero exit, which rejects.
  await prismaCli(
    "migrate", "diff", "--exit-code",
    "--from-config-datasource",
    "--to-schema", "prisma/schema.prisma",
  );
});
