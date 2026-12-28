import { createHash, randomBytes } from "node:crypto";
import { DomainError } from "@forge/shared";
import type { EmailToken, EmailTokenKind, Prisma } from "../../generated/prisma/client.ts";

const HOUR_MS = 3_600_000;
const TTL_MS: Readonly<Record<EmailTokenKind, number>> = {
  VERIFY_EMAIL: 24 * HOUR_MS,
  CHANGE_EMAIL: 24 * HOUR_MS,
  RESET_PASSWORD: HOUR_MS,
};

/** Plain SHA-256, like for refresh tokens: 256 random bits cannot be guessed. */
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** Returns a token for a link. Links of the same kind that were sent before stop working. */
export async function createEmailToken(
  tx: Prisma.TransactionClient,
  { userId, kind, email }: { userId: string; kind: EmailTokenKind; email: string },
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await tx.emailToken.deleteMany({ where: { userId, kind } });
  await tx.emailToken.create({
    data: { userId, kind, email, tokenHash: hashOf(token), expiresAt: new Date(Date.now() + TTL_MS[kind]) },
  });
  return token;
}

/** Takes a token, which then no longer works. Throws if it is not valid. */
export async function takeEmailToken(
  tx: Prisma.TransactionClient,
  token: string,
  kinds: EmailTokenKind[],
): Promise<EmailToken> {
  const [taken] = await tx.$queryRaw<EmailToken[]>`
    DELETE FROM "EmailToken"
    WHERE "tokenHash" = ${hashOf(token)}::char(64) AND "expiresAt" > now()
      AND "kind"::text = ANY(${kinds})
    RETURNING *`;
  if (!taken) {
    throw new DomainError("NOT_FOUND", "This link has expired, or it was used before. Ask for a new one.");
  }
  return taken;
}
