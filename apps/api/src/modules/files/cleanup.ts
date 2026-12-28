import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../lib/prisma.ts";
import type { BlobStore } from "../../lib/s3.ts";

const HOUR_MS = 3_600_000;
/** How old a blob must be, and then how long it must have been unused, to be deleted. */
const GRACE_MS = 24 * HOUR_MS;
const DELETES_AT_ONCE = 500;

/** Tokens that expired are refused anyway, so nothing misses them. */
export async function deleteExpiredTokens(prisma: PrismaClient, now = new Date()): Promise<number> {
  const where = { expiresAt: { lte: now } };
  const results = await Promise.all([
    prisma.refreshToken.deleteMany({ where }),
    prisma.emailToken.deleteMany({ where }),
    prisma.appSession.deleteMany({ where }),
  ]);
  return results.reduce((sum, { count }) => sum + count, 0);
}

/** Run it before a blob is stored. Waits if the blob is being deleted right now. */
export async function keepBlob(prisma: PrismaClient, sha256: string): Promise<void> {
  await prisma.unusedBlob.deleteMany({ where: { sha256 } });
}

/**
 * Deletes content that no version and no published app has used for a day (D106). It takes two
 * looks: one marks what is unused, and one a day later deletes what is still marked. Storing the
 * same content again takes the mark away first, so that nothing is deleted under a commit.
 *
 * The bucket must belong to this database alone: whatever the database does not know is unused.
 */
export async function deleteUnusedBlobs(
  { prisma, blobs }: { prisma: PrismaClient; blobs: BlobStore },
  now = new Date(),
): Promise<number> {
  const before = new Date(now.getTime() - GRACE_MS);
  await prisma.$executeRaw`
    DELETE FROM "UnusedBlob" b
    WHERE EXISTS (SELECT 1 FROM "SnapshotFile" f WHERE f."sha256" = b."sha256")
       OR EXISTS (SELECT 1 FROM "PublishedFile" f WHERE f."sha256" = b."sha256")`;

  let deleted = 0;
  const due = await prisma.unusedBlob.findMany({
    where: { markedAt: { lte: before } },
    select: { sha256: true },
    take: DELETES_AT_ONCE,
  });
  for (const { sha256 } of due) {
    // The row stays locked until the blob is gone, which is what keepBlob waits for.
    deleted += await prisma.$transaction(async (tx) => {
      const count = await tx.$executeRaw`
        DELETE FROM "UnusedBlob" b
        WHERE b."sha256" = ${sha256}::char(64) AND b."markedAt" <= ${before}
          AND NOT EXISTS (SELECT 1 FROM "SnapshotFile" f WHERE f."sha256" = b."sha256")
          AND NOT EXISTS (SELECT 1 FROM "PublishedFile" f WHERE f."sha256" = b."sha256")`;
      if (count > 0) await blobs.delete(sha256);
      return count;
    }, { timeout: 15_000 });
  }

  for await (const hashes of blobs.listBefore(before)) {
    await prisma.$executeRaw`
      INSERT INTO "UnusedBlob" ("sha256", "markedAt")
      SELECT h, ${now} FROM unnest(${hashes}::text[]) AS h
      WHERE NOT EXISTS (SELECT 1 FROM "SnapshotFile" f WHERE f."sha256" = h)
        AND NOT EXISTS (SELECT 1 FROM "PublishedFile" f WHERE f."sha256" = h)
      ON CONFLICT DO NOTHING`;
  }
  return deleted;
}

/** Cleans up every hour. Several API instances may do so at once. */
export function startCleanup(app: FastifyInstance): void {
  let running = Promise.resolve();
  const run = (what: string, work: () => Promise<number>) =>
    work().then(
      (count) => { if (count > 0) app.log.info({ count }, `Deleted ${what}`); },
      (error: unknown) => { app.log.error({ err: error }, `Could not delete ${what}`); },
    );
  const timer = setInterval(() => {
    running = running
      .then(() => run("expired tokens", () => deleteExpiredTokens(app.prisma)))
      .then(() => run("unused files", () => deleteUnusedBlobs(app)));
  }, HOUR_MS);
  app.addHook("preClose", async () => {
    clearInterval(timer);
    await running;
  });
}
