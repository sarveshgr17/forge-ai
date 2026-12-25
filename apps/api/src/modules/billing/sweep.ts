import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../lib/prisma.ts";

const SWEEP_EVERY_MS = 60_000;

/**
 * Settles reservations that a crash left open. What was really used is unknown, so they are
 * charged in full, as an estimate. Safe to run in several API instances at once.
 */
export function sweepExpiredReservations(prisma: PrismaClient, now = new Date()): Promise<number> {
  return prisma.$executeRaw`
    UPDATE "UsageLog"
    SET "promptTokens" = "reservedTokens", "completionTokens" = 0, "thinkingTokens" = 0,
        "chargedTokens" = "reservedTokens", "isEstimated" = true,
        "outcome" = 'EXPIRED', "settledAt" = ${now}
    WHERE "settledAt" IS NULL AND "expiresAt" <= ${now}`;
}

/** Sweeps when the API starts, and every minute until it closes. */
export function startSweep(app: FastifyInstance): void {
  let timer: NodeJS.Timeout | undefined;
  let running = Promise.resolve();
  const sweep = () => {
    running = sweepExpiredReservations(app.prisma).then(
      (count) => {
        if (count > 0) app.log.warn({ count }, "Settled token reservations left by a crash");
      },
      (error: unknown) => { app.log.error({ err: error }, "Sweeping token reservations failed"); },
    );
  };
  app.addHook("onReady", (done) => {
    sweep();
    timer = setInterval(sweep, SWEEP_EVERY_MS);
    done();
  });
  app.addHook("preClose", async () => {
    clearInterval(timer);
    await running;
  });
}
