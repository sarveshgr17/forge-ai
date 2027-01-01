import { randomInt, randomUUID } from "node:crypto";
import {
  DomainError,
  type ExpireResult,
  type FileEntry,
  type ReportStatusInput,
  type ReportStatusResult,
  type SandboxFile,
  type SandboxFiles,
} from "@forge/shared";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { Prisma, SandboxProviderKind, SandboxSession } from "../../generated/prisma/client.ts";
import type { Jobs } from "../../lib/jobs.ts";
import type { PrismaClient } from "../../lib/prisma.ts";
import type { BlobStore } from "../../lib/s3.ts";
import type { Signals } from "../../lib/signals.ts";
import type { Metrics } from "../../telemetry.ts";
import { lockUser, QUEUEING } from "../billing/quota.ts";
import { getHead, getSnapshot } from "../snapshots/service.ts";
import { lockProject } from "./lock.ts";

export interface SandboxSettings {
  provider: SandboxProviderKind;
  maxPerUser: number;
  idleTtlMs: number;
  maxLifetimeMs: number;
}

/** The sandbox sessions of all projects. Only the runner touches the sandboxes themselves. */
export interface Sandboxes {
  /** Runs the current head, in the project's sandbox if it has a good one, or else in a new one. */
  deploy: (request: { projectId: string; userId: string }) => Promise<SandboxSession>;
  /** Ends the project's preview, if it has one. */
  stop: (projectId: string) => Promise<void>;
  /** Has a sandbox removed whose session was deleted. */
  remove: (session: SandboxSession) => Promise<void>;
  /** Sends the head to the project's sandbox, if it has one. Never fails. */
  push: (projectId: string) => Promise<void>;

  /** What the app printed before its deploy failed, if that is known. Never fails. */
  outputOf: (sessionId: string) => Promise<string | undefined>;

  // For the runner:
  report: (sessionId: string, input: ReportStatusInput) => Promise<ReportStatusResult>;
  files: (sessionId: string) => Promise<SandboxFiles>;
  changes: (sessionId: string) => Promise<SandboxFiles>;
  synced: (sessionId: string, snapshotId: string) => Promise<void>;
  expire: (sessionId: string) => Promise<ExpireResult>;
  /** Ends overdue sessions. Returns those of `sessionIds` that are over or do not exist. */
  reconcile: (sessionIds: string[]) => Promise<string[]>;

  /** For the preview proxy: somebody is looking at the sandbox. */
  touch: (sessionId: string) => Promise<void>;
}

/** Long enough for the runner to start each download, and no longer. */
const URL_TTL_S = 120;

/** Nobody looks at why a deploy failed after this. */
const OUTPUT_TTL_S = 3600;
const outputKey = (sessionId: string) => `forge:deploy-output:${sessionId}`;

const SLUG_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
export const createSlug = (): string =>
  Array.from({ length: 24 }, () => SLUG_ALPHABET[randomInt(SLUG_ALPHABET.length)]).join("");

/** For the runner, which has no access to storage of its own. */
export const withUrls = (blobs: BlobStore, files: FileEntry[]): Promise<SandboxFile[]> =>
  Promise.all(
    files.map(async (file) => ({ ...file, url: await blobs.presignGet(file.sha256, URL_TTL_S) })),
  );

const notFound = () => new DomainError("NOT_FOUND", "Sandbox not found");

export function createSandboxes(
  {
    prisma,
    redis,
    blobs,
    jobs,
    signals,
    metrics,
    log,
  }: {
    prisma: PrismaClient;
    redis: Redis;
    blobs: BlobStore;
    jobs: Jobs;
    signals: Signals;
    metrics: Metrics;
    log: FastifyBaseLogger;
  },
  { provider, maxPerUser, idleTtlMs, maxLifetimeMs }: SandboxSettings,
): Sandboxes {
  const endOf = (createdAt: Date) => new Date(createdAt.getTime() + maxLifetimeMs);
  const idleExpiry = (createdAt: Date) =>
    new Date(Math.min(Date.now() + idleTtlMs, endOf(createdAt).getTime()));

  /** The runner also finds these by itself within a minute, so failing here is not fatal. */
  async function remove({ id: sessionId, slug }: SandboxSession): Promise<void> {
    await signals.send(sessionId);
    await jobs.remove({ sessionId, slug }).catch((error: unknown) => {
      log.warn({ err: error, sessionId }, "Could not queue the removal of a sandbox");
    });
  }

  async function requireLive(sessionId: string): Promise<SandboxSession> {
    const session = await prisma.sandboxSession.findUnique({ where: { id: sessionId } });
    if (!session || session.endedAt) throw notFound();
    return session;
  }

  /** Restarts the idle time. Does nothing if the session has ended meanwhile. */
  async function extend({ id, createdAt }: SandboxSession): Promise<void> {
    await prisma.sandboxSession.updateMany({
      where: { id, endedAt: null },
      data: { lastActiveAt: new Date(), expiresAt: idleExpiry(createdAt) },
    });
  }

  async function push(projectId: string): Promise<void> {
    try {
      const where = { projectId, endedAt: null, status: "READY" } as const;
      const session = await prisma.sandboxSession.findFirst({ where });
      if (!session) return; // a deploy in progress catches up when it is ready
      await extend(session);
      await jobs.sync({ sessionId: session.id });
    } catch (error) {
      log.warn({ err: error, projectId }, "Could not push a new version to the sandbox");
    }
  }

  return {
    remove,
    push,

    async stop(projectId) {
      const ended = await prisma.sandboxSession.updateManyAndReturn({
        where: { projectId, endedAt: null },
        data: { status: "STOPPED", endedAt: new Date() },
      });
      await Promise.all(ended.map(remove));
    },

    async outputOf(sessionId) {
      try {
        return (await redis.get(outputKey(sessionId))) ?? undefined;
      } catch (error) {
        log.warn({ err: error, sessionId }, "Could not read why a deploy failed");
        return undefined;
      }
    },

    async deploy({ projectId, userId }) {
      const { session, replaced, reuse } = await prisma.$transaction(async (tx) => {
        await lockUser(tx, userId); // before the project, see there
        const { headSnapshotId } = await lockProject(tx, projectId);
        if (headSnapshotId === null) throw new Error(`Project ${projectId} has no head snapshot`);

        // Not somebody else's, which counts against them, nor one that ends soon.
        const [reused] = await tx.sandboxSession.updateManyAndReturn({
          where: {
            projectId,
            userId,
            endedAt: null,
            status: "READY",
            expiresAt: { gt: new Date() },
            createdAt: { gt: new Date(Date.now() - maxLifetimeMs + idleTtlMs) },
          },
          data: {
            status: "QUEUED",
            jobId: randomUUID(),
            lastActiveAt: new Date(),
            expiresAt: new Date(Date.now() + idleTtlMs),
          },
        });
        if (reused) return { session: reused, replaced: [], reuse: true };

        const replaced = await tx.sandboxSession.updateManyAndReturn({
          where: { projectId, endedAt: null },
          data: { status: "STOPPED", endedAt: new Date() },
        });
        const active = await tx.sandboxSession.findMany({
          where: { userId, endedAt: null },
          select: { project: { select: { name: true } } },
          orderBy: { createdAt: "asc" },
        });
        if (active.length >= maxPerUser) {
          const names = active.map(({ project }) => `“${project.name}”`).join(" and ");
          const message = `You can have ${String(maxPerUser)} previews at a time. Stop one first: ${names}.`;
          throw new DomainError("SANDBOX_LIMIT_REACHED", message);
        }
        // Always the same address, so that what an app keeps in the browser is still there (D103).
        const project = await tx.project.findUniqueOrThrow({
          where: { id: projectId },
          select: { previewSlug: true },
        });
        const slug = project.previewSlug ?? createSlug();
        if (project.previewSlug === null) {
          await tx.project.update({ where: { id: projectId }, data: { previewSlug: slug } });
        }
        const createdAt = new Date();
        const session = await tx.sandboxSession.create({
          data: {
            projectId,
            userId,
            snapshotId: headSnapshotId,
            provider,
            slug,
            jobId: randomUUID(),
            createdAt,
            expiresAt: idleExpiry(createdAt),
          },
        });
        return { session, replaced, reuse: false };
      }, QUEUEING);
      await Promise.all(replaced.map(remove));

      const { id: sessionId, slug, jobId, createdAt, expiresAt } = session;
      try {
        // First, so that a deploy never runs without something that will end it.
        await jobs.reapAt(expiresAt, { sessionId, slug });
        await jobs.deploy(jobId, { sessionId, slug, endsBy: endOf(createdAt).toISOString(), reuse });
      } catch (cause) {
        await prisma.sandboxSession.updateMany({
          where: { id: sessionId, endedAt: null },
          data: { status: "FAILED", errorCode: "QUEUE_UNAVAILABLE", endedAt: new Date() },
        });
        throw new DomainError("SERVICE_UNAVAILABLE", "Previews are unavailable. Try again.", { cause });
      }
      return session;
    },

    async report(sessionId, input) {
      const where: Prisma.SandboxSessionWhereInput = { id: sessionId, endedAt: null };
      let wasReady = false; // a restart, which says nothing about how long a deploy takes
      let data: Prisma.SandboxSessionUpdateManyMutationInput;
      if (input.status === "FAILED") {
        data = { status: "FAILED", errorCode: input.errorCode, endedAt: new Date() };
        const output = input.output?.toWellFormed().replaceAll("\0", "").trim();
        if (output) {
          // First, so that it is there when the clients hear of the failure.
          await redis.set(outputKey(sessionId), output, "EX", OUTPUT_TTL_S).catch((error: unknown) => {
            log.warn({ err: error, sessionId }, "Could not keep why a deploy failed");
          });
        }
      } else {
        where.status = { not: "READY" };
        data = { status: input.status };
        if (input.providerRef !== undefined) data.providerRef = input.providerRef;
        if (input.status === "READY") {
          if (input.jobId !== undefined) where.jobId = input.jobId;
          const session = await prisma.sandboxSession.findUnique({ where: { id: sessionId } });
          wasReady = (session?.readyAt ?? null) !== null;
          const now = new Date();
          data.readyAt = now;
          data.lastActiveAt = now;
          data.expiresAt = idleExpiry(session?.createdAt ?? now);
        }
      }
      const [updated] = await prisma.sandboxSession.updateManyAndReturn({ where, data });
      if (!updated) {
        const session = await prisma.sandboxSession.findUnique({ where: { id: sessionId } });
        return { accepted: false, status: session?.status ?? "STOPPED" };
      }
      if ((input.status === "READY" || input.status === "FAILED") && !(wasReady || (input.status === "FAILED" && updated.readyAt !== null))) {
        const outcome = input.status === "FAILED" ? input.errorCode : "ready";
        metrics.deploy(outcome, (Date.now() - updated.createdAt.getTime()) / 1000);
      }
      await signals.send(sessionId);
      // Changes made during the deploy. Nothing happens if there were none.
      if (updated.status === "READY") await push(updated.projectId);
      return { accepted: true, status: updated.status };
    },

    async files(sessionId) {
      const { projectId, snapshotId } = await requireLive(sessionId);
      const { files } = await getSnapshot(prisma, projectId, snapshotId);
      return { snapshotId, files: await withUrls(blobs, files), deleted: [] };
    },

    async changes(sessionId) {
      const { projectId, snapshotId } = await requireLive(sessionId);
      const [before, head] = await Promise.all([
        getSnapshot(prisma, projectId, snapshotId),
        getHead(prisma, projectId),
      ]);
      const old = new Map(before.files.map((file) => [file.path, file.sha256]));
      const kept = new Set(head.files.map((file) => file.path));
      return {
        snapshotId: head.id,
        files: await withUrls(blobs, head.files.filter((file) => old.get(file.path) !== file.sha256)),
        deleted: before.files.map((file) => file.path).filter((path) => !kept.has(path)),
      };
    },

    async synced(sessionId, snapshotId) {
      await prisma.sandboxSession.updateMany({
        where: { id: sessionId, endedAt: null, project: { snapshots: { some: { id: snapshotId } } } },
        data: { snapshotId },
      });
    },

    async expire(sessionId) {
      const now = new Date();
      const { count } = await prisma.sandboxSession.updateMany({
        where: { id: sessionId, endedAt: null, expiresAt: { lte: now } },
        data: { status: "EXPIRED", endedAt: now },
      });
      if (count > 0) await signals.send(sessionId);
      const session = await prisma.sandboxSession.findUnique({ where: { id: sessionId } });
      if (!session || session.endedAt) return { over: true };
      return { over: false, expiresAt: session.expiresAt.toISOString() };
    },

    async touch(sessionId) {
      await extend(await requireLive(sessionId));
    },

    async reconcile(sessionIds) {
      const now = new Date();
      const overdue = await prisma.sandboxSession.updateManyAndReturn({
        where: { endedAt: null, expiresAt: { lte: now } },
        data: { status: "EXPIRED", endedAt: now },
        select: { id: true },
      });
      await Promise.all(overdue.map(({ id }) => signals.send(id)));
      const rows = await prisma.sandboxSession.findMany({
        where: { id: { in: sessionIds }, endedAt: null },
        select: { id: true },
      });
      const live = new Set(rows.map(({ id }) => id));
      return sessionIds.filter((id) => !live.has(id));
    },
  };
}
