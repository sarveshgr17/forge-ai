import { randomUUID } from "node:crypto";
import { DomainError } from "@forge/shared";
import type { Redis } from "ioredis";
import type { Prisma } from "../../generated/prisma/client.ts";
import { lockProject } from "../projects/lock.ts";

/** How long a project stays blocked if the API crashes during a turn. */
export const LOCK_TTL_MS = 30_000;
const RENEW_EVERY_MS = 10_000;

// Both act only on the caller's own lock, never on one that somebody else took since.
const RENEW = `if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2]) end return 0`;
const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1]) end return 0`;

const keyOf = (projectId: string) => `forge:generation:${projectId}`;

const inProgress = () =>
  new DomainError("GENERATION_IN_PROGRESS", "The AI is working on this project. Wait until it is done.");

const unavailable = (cause: unknown) =>
  new DomainError("SERVICE_UNAVAILABLE", "The project's state is unavailable. Try again.", { cause });

export interface GenerationLock {
  release: () => Promise<void>;
}

/**
 * Makes this the project's only turn, or throws GENERATION_IN_PROGRESS. Calls `onLost` if the
 * lock could not be kept. The head is safe even then, because commits compare it.
 */
export async function acquireGenerationLock(
  redis: Redis,
  projectId: string,
  onLost: () => void,
  renewEveryMs = RENEW_EVERY_MS,
): Promise<GenerationLock> {
  const key = keyOf(projectId);
  const token = randomUUID();
  const acquired = await redis.set(key, token, "PX", LOCK_TTL_MS, "NX").catch((error: unknown) => {
    throw unavailable(error);
  });
  if (acquired !== "OK") throw inProgress();

  let heldUntil = Date.now() + LOCK_TTL_MS;
  const timer = setInterval(() => {
    const renewedAt = Date.now();
    void redis.eval(RENEW, 1, key, token, LOCK_TTL_MS).then(
      (renewed) => {
        if (renewed === 1) heldUntil = renewedAt + LOCK_TTL_MS;
        else lose();
      },
      () => {
        if (Date.now() >= heldUntil) lose(); // until then, a short outage does no harm
      },
    );
  }, renewEveryMs);
  let isOver = false;
  function lose(): void {
    clearInterval(timer);
    if (!isOver) onLost();
    isOver = true;
  }

  return {
    async release() {
      isOver = true;
      clearInterval(timer);
      await redis.eval(RELEASE, 1, key, token).catch(() => undefined); // it expires by itself
    },
  };
}

/**
 * Throws GENERATION_IN_PROGRESS during a turn. For transactions that move the head by hand.
 *
 * Takes the project's row lock before looking. A turn does the opposite: it takes its lock,
 * and then waits for the row lock once before reading the head. So either this sees the turn,
 * or the turn sees this change.
 */
export async function refuseDuringGeneration(
  tx: Prisma.TransactionClient,
  redis: Redis,
  projectId: string,
): Promise<void> {
  await lockProject(tx, projectId);
  const held = await redis.exists(keyOf(projectId)).catch((error: unknown) => {
    throw unavailable(error);
  });
  if (held) throw inProgress();
}
