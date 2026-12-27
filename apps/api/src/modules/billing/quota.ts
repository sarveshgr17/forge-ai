import { DomainError } from "@forge/shared";
import type { Prisma, UsageOutcome } from "../../generated/prisma/client.ts";
import type { PrismaClient } from "../../lib/prisma.ts";
import { dailyThinkLimit, dailyTokenLimit } from "./plans.ts";

/** Longer than any turn may run, so that only a crash leaves a reservation to expire. */
export const RESERVATION_TTL_MS = 15 * 60_000;

/** One user's requests queue for the same row, so they may wait longer than Prisma's 2 seconds. */
export const QUEUEING = { maxWait: 10_000, timeout: 10_000 };

export interface TokenUsage {
  promptTokens: number;
  /** Excludes thinking. */
  completionTokens: number;
  thinkingTokens: number;
  isEstimated: boolean;
}

export const quotaExceeded = () =>
  new DomainError("QUOTA_EXCEEDED", "You have reached today's AI limit. It resets at midnight UTC.");

/**
 * Lets one change to a user's reservations, or sandboxes, happen at a time. NO KEY, because
 * inserting a row that refers to the user, such as a snapshot, must not wait for this: that
 * insert may hold the project that a reservation refers to, and the two would deadlock. For
 * the same reason, whoever locks a project too must lock the user first.
 */
export async function lockUser(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId}::uuid FOR NO KEY UPDATE`;
}

interface UsageQuery {
  userId: string;
  usageDate: Date;
  exceptTurnId?: string;
}

/** A user's tokens of one UTC day. Open reservations count in full, except `exceptTurnId`'s. */
export async function usedTokens(
  db: Prisma.TransactionClient,
  { userId, usageDate, exceptTurnId }: UsageQuery,
): Promise<number> {
  const day = usageDate.toISOString().slice(0, 10);
  const [row] = await db.$queryRaw<{ used: bigint }[]>`
    SELECT COALESCE(
      SUM(CASE WHEN "settledAt" IS NULL THEN "reservedTokens" ELSE "chargedTokens" END), 0
    )::bigint AS "used"
    FROM "UsageLog"
    WHERE "userId" = ${userId}::uuid AND "usageDate" = ${day}::date
      AND "turnId" IS DISTINCT FROM ${exceptTurnId ?? null}::uuid`;
  return Number(row?.used ?? 0);
}

/** Messages that thought on one UTC day. One that failed does not count, one under way does. */
export function usedThinks(
  db: Prisma.TransactionClient,
  { userId, usageDate }: Pick<UsageQuery, "userId" | "usageDate">,
): Promise<number> {
  return db.usageLog.count({
    where: { userId, usageDate, isThink: true, OR: [{ outcome: null }, { outcome: { not: "FAILED" } }] },
  });
}

/** Needs the lock on the user, so that two at once cannot both take the last one. */
async function requireThink(tx: Prisma.TransactionClient, userId: string, now: Date): Promise<void> {
  const open = await tx.usageLog.count({
    where: { userId, isThink: true, settledAt: null, expiresAt: { gt: now } },
  });
  if (open > 0) {
    throw new DomainError("GENERATION_IN_PROGRESS", "Another Think message of yours is still running");
  }
  const limit = dailyThinkLimit(await tx.subscription.findUnique({ where: { userId } }));
  if (limit !== null && (await usedThinks(tx, { userId, usageDate: now })) >= limit) {
    throw new DomainError(
      "QUOTA_EXCEEDED",
      `You have used today's ${String(limit)} Think messages. Normal messages still work.`,
    );
  }
}

/** What is left of a day's limit. */
async function remainingTokens(tx: Prisma.TransactionClient, query: UsageQuery): Promise<number> {
  const { userId } = query;
  const subscription = await tx.subscription.findUnique({ where: { userId } });
  return dailyTokenLimit(subscription) - (await usedTokens(tx, query));
}

/** Sets tokens aside before the model is called, or throws QUOTA_EXCEEDED. */
export async function reserveTokens(
  prisma: PrismaClient,
  request: {
    userId: string;
    projectId: string | null;
    turnId: string;
    model: string;
    tokens: number;
    isThink?: boolean;
  },
  now = new Date(),
): Promise<void> {
  const { tokens, ...details } = request;
  await prisma.$transaction(async (tx) => {
    await lockUser(tx, request.userId);
    const { userId, turnId } = request;
    if (request.isThink) await requireThink(tx, userId, now);
    const remaining = await remainingTokens(tx, { userId, usageDate: now, exceptTurnId: turnId });
    if (tokens > remaining) throw quotaExceeded();
    await tx.usageLog.create({
      data: {
        ...details,
        reservedTokens: tokens,
        usageDate: now,
        expiresAt: new Date(now.getTime() + RESERVATION_TTL_MS),
      },
    });
  }, QUEUEING);
}

/**
 * Raises a turn's reservation to `tokens` in total. Returns false, and changes nothing, if the
 * limit does not allow it. A turn that runs past midnight stays on the day it started.
 */
export async function extendReservation(
  prisma: PrismaClient,
  { userId, turnId, tokens }: { userId: string; turnId: string; tokens: number },
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const row = await tx.usageLog.findUnique({ where: { turnId } });
    if (!row || row.settledAt) return false;
    if (tokens <= row.reservedTokens) return true;
    const { usageDate } = row;
    if (tokens > (await remainingTokens(tx, { userId, usageDate, exceptTurnId: turnId }))) return false;
    const { count } = await tx.usageLog.updateMany({
      where: { turnId, settledAt: null },
      data: { reservedTokens: tokens },
    });
    return count === 1;
  }, QUEUEING);
}

/** Replaces a reservation by what was used. Returns false if it was settled before. */
export async function settleTokens(
  db: Prisma.TransactionClient,
  turnId: string,
  { usage, outcome }: { usage: TokenUsage; outcome: UsageOutcome },
): Promise<boolean> {
  const { promptTokens, completionTokens, thinkingTokens } = usage;
  const { count } = await db.usageLog.updateMany({
    where: { turnId, settledAt: null },
    data: {
      ...usage,
      chargedTokens: promptTokens + completionTokens + thinkingTokens,
      outcome,
      settledAt: new Date(),
    },
  });
  return count === 1;
}
