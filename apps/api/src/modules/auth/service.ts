import { randomUUID } from "node:crypto";
import { DomainError, type LoginInput, type SignupInput, type User } from "@forge/shared";
import { Prisma, type User as UserRow } from "../../generated/prisma/client.ts";
import type { PrismaClient } from "../../lib/prisma.ts";
import { hashPassword, verifyPassword } from "./password.ts";
import { createRefreshToken, hashRefreshToken } from "./tokens.ts";

/** A token unused for this long expires. Each rotation starts a new period. */
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface Session {
  user: User;
  refreshToken: string;
}

export function toUser({ id, email, name, emailVerifiedAt, createdAt }: UserRow): User {
  return { id, email, name, isEmailVerified: emailVerifiedAt !== null, createdAt: createdAt.toISOString() };
}

export const isTaken = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
export const emailTaken = (cause?: unknown) =>
  new DomainError("EMAIL_TAKEN", "That email is already registered", { cause });

function newToken(familyId: string) {
  const { token, tokenHash } = createRefreshToken();
  const expiresAt = new Date(Date.now() + REFRESH_TTL_SECONDS * 1000);
  return { token, row: { familyId, tokenHash, expiresAt } };
}

export async function signup(
  prisma: PrismaClient,
  input: SignupInput,
  { isVerified }: { isVerified: boolean },
): Promise<Session> {
  const passwordHash = await hashPassword(input.password);
  const { token, row } = newToken(randomUUID());
  try {
    const user = await prisma.user.create({
      data: {
        email: input.email,
        name: input.name,
        passwordHash,
        emailVerifiedAt: isVerified ? new Date() : null,
        subscription: { create: {} },
        refreshTokens: { create: row },
      },
    });
    return { user: toUser(user), refreshToken: token };
  } catch (cause) {
    throw isTaken(cause) ? emailTaken(cause) : cause;
  }
}

export async function login(prisma: PrismaClient, input: LoginInput): Promise<Session> {
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  const valid = await verifyPassword(user?.passwordHash, input.password);
  if (!user || !valid) {
    throw new DomainError("INVALID_CREDENTIALS", "Wrong email or password");
  }
  const { token, row } = newToken(randomUUID());
  await prisma.refreshToken.create({ data: { ...row, userId: user.id } });
  return { user: toUser(user), refreshToken: token };
}

/**
 * Finds a token after locking its user, so that rotation, reuse and logout run one at a
 * time. Without the lock, revoking a family could miss a token being added to it.
 */
async function lockToken(tx: Prisma.TransactionClient, token: string) {
  const tokenHash = hashRefreshToken(token);
  await tx.$queryRaw`
    SELECT 1 FROM "User"
    WHERE "id" = (SELECT "userId" FROM "RefreshToken" WHERE "tokenHash" = ${tokenHash}::char(64))
    FOR NO KEY UPDATE`;
  // A separate statement, so that it sees what the previous lock holder committed.
  return tx.refreshToken.findUnique({ where: { tokenHash }, include: { user: true } });
}

async function revokeFamily(tx: Prisma.TransactionClient, familyId: string): Promise<void> {
  await tx.refreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export type RefreshResult =
  | { status: "rotated"; session: Session }
  | { status: "invalid" }
  | { status: "reused"; userId: string; familyId: string };

/** Returns failures instead of throwing, because a throw would roll back the revocation. */
export function refresh(prisma: PrismaClient, token: string): Promise<RefreshResult> {
  return prisma.$transaction(async (tx) => {
    const current = await lockToken(tx, token);
    if (!current) return { status: "invalid" };
    const { id, userId, familyId } = current;
    if (current.revokedAt) {
      await revokeFamily(tx, familyId);
      return { status: "reused", userId, familyId };
    }
    if (current.expiresAt <= new Date()) return { status: "invalid" };

    const next = newToken(familyId);
    const { id: replacedById } = await tx.refreshToken.create({ data: { ...next.row, userId } });
    await tx.refreshToken.update({
      where: { id },
      data: { revokedAt: new Date(), replacedById },
    });
    return {
      status: "rotated",
      session: { user: toUser(current.user), refreshToken: next.token },
    };
  });
}

export async function logout(prisma: PrismaClient, token: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const current = await lockToken(tx, token);
    if (current) await revokeFamily(tx, current.familyId);
  });
}
