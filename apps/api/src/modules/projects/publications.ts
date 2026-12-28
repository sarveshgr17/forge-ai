import { randomInt } from "node:crypto";
import {
  type CheckFiles,
  DomainError,
  MAX_SITE_BYTES,
  MAX_SITE_FILES,
  previewOrigin,
  type PublishResult,
  type PublishState,
} from "@forge/shared";
import type { FastifyBaseLogger } from "fastify";
import type { Prisma } from "../../generated/prisma/client.ts";
import type { Jobs } from "../../lib/jobs.ts";
import type { PrismaClient } from "../../lib/prisma.ts";
import type { BlobStore } from "../../lib/s3.ts";
import type { Signals } from "../../lib/signals.ts";
import { getSnapshot } from "../snapshots/service.ts";
import { lockProject } from "./lock.ts";
import { createSlug, withUrls } from "./sandboxes.ts";

/** Longer than any build takes, so whatever is still open has lost its runner. */
const TIMEOUT_MS = 10 * 60_000;

const FAILED = "The app could not be published. Try again.";

export interface SiteFile {
  content: Buffer;
  sha256: string;
  path: string;
}

/** Builds of apps for the public. A project has at most one that is live (D107). */
export interface Publications {
  state: (projectId: string) => Promise<PublishState>;
  /** Builds the head. Does nothing if a build is under way. */
  start: (request: { projectId: string; userId: string }) => Promise<PublishState>;
  /** Takes the app off the internet. Its address stays its own. */
  stop: (projectId: string) => Promise<void>;
  /** What `signals` says when a project's state has changed. */
  topicOf: (projectId: string) => string;

  // For the runner. These throw NOT_FOUND when the build is over.
  files: (publicationId: string) => Promise<CheckFiles>;
  addFile: (publicationId: string, path: string, content: Buffer) => Promise<void>;
  finish: (publicationId: string, result: PublishResult) => Promise<void>;
  /** Those of `ids` that are not builds under way. */
  without: (ids: string[]) => Promise<string[]>;

  /** For the preview proxy: what a published app has at a path. */
  read: (siteName: string, path: string) => Promise<SiteFile>;
}

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

/** From the project's name, so that people recognise it, with an end that nobody else has. */
export function createSiteName(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  const end = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  return `${words || "app"}-${end}`;
}

export function createPublications(
  {
    prisma,
    blobs,
    jobs,
    signals,
    log,
  }: { prisma: PrismaClient; blobs: BlobStore; jobs: Jobs; signals: Signals; log: FastifyBaseLogger },
  { sitesUrl }: { sitesUrl: string },
): Publications {
  const topicOf = (projectId: string) => `publish:${projectId}`;
  const notFound = () => new DomainError("NOT_FOUND", "Publication not found");

  async function requireOpen(tx: Prisma.TransactionClient, id: string) {
    const publication = await tx.publication.findUnique({ where: { id } });
    if (!publication || publication.endedAt) throw notFound();
    return publication;
  }

  async function fail(id: string, error: string): Promise<void> {
    const failed = await prisma.publication.updateManyAndReturn({
      where: { id, endedAt: null },
      data: { status: "FAILED", error, endedAt: new Date() },
    });
    for (const { projectId } of failed) await signals.send(topicOf(projectId));
  }

  async function state(projectId: string): Promise<PublishState> {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: {
        siteName: true,
        livePublication: { include: { snapshot: { select: { version: true } } } },
        publications: {
          orderBy: { id: "desc" },
          take: 1,
          include: { snapshot: { select: { version: true } } },
        },
      },
    });
    if (!project) throw new DomainError("NOT_FOUND", "Project not found");
    const { siteName, livePublication: live, publications: [latest] } = project;
    const isLost = latest?.endedAt === null && latest.createdAt.getTime() < Date.now() - TIMEOUT_MS;
    return {
      live: siteName !== null && live
        ? {
            url: previewOrigin(sitesUrl, siteName),
            version: live.snapshot.version,
            publishedAt: (live.endedAt ?? live.createdAt).toISOString(),
          }
        : null,
      latest: latest
        ? {
            status: isLost ? "FAILED" : latest.status,
            version: latest.snapshot.version,
            error: isLost ? FAILED : latest.error,
          }
        : null,
    };
  }

  return {
    topicOf,
    state,

    async start({ projectId, userId }) {
      const created = await prisma.$transaction(async (tx) => {
        const { headSnapshotId } = await lockProject(tx, projectId);
        if (headSnapshotId === null) throw new Error(`Project ${projectId} has no head snapshot`);
        await tx.publication.updateMany({
          where: { projectId, endedAt: null, createdAt: { lt: new Date(Date.now() - TIMEOUT_MS) } },
          data: { status: "FAILED", error: FAILED, endedAt: new Date() },
        });
        if (await tx.publication.findFirst({ where: { projectId, endedAt: null } })) return undefined;
        const project = await tx.project.findUniqueOrThrow({ where: { id: projectId } });
        if (project.siteName === null) {
          await tx.project.update({
            where: { id: projectId },
            data: { siteName: createSiteName(project.name) },
          });
        }
        return tx.publication.create({ data: { projectId, userId, snapshotId: headSnapshotId } });
      });
      if (created) {
        try {
          await jobs.publish({ publicationId: created.id, slug: createSlug() });
        } catch (cause) {
          await fail(created.id, FAILED);
          throw new DomainError("SERVICE_UNAVAILABLE", "Publishing is unavailable. Try again.", { cause });
        }
      }
      return state(projectId);
    },

    async stop(projectId) {
      await prisma.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        // The live one goes too, and with it the project's reference to it.
        await tx.publication.deleteMany({ where: { projectId } });
      });
      await signals.send(topicOf(projectId));
    },

    async files(publicationId) {
      const { projectId, snapshotId } = await requireOpen(prisma, publicationId);
      await prisma.publication.updateMany({
        where: { id: publicationId, endedAt: null },
        data: { status: "BUILDING" },
      });
      await prisma.publishedFile.deleteMany({ where: { publicationId } }); // of a runner that died
      await signals.send(topicOf(projectId));
      const { files } = await getSnapshot(prisma, projectId, snapshotId);
      return { files: await withUrls(blobs, files) };
    },

    async addFile(publicationId, path, content) {
      await requireOpen(prisma, publicationId);
      // First, so that a slow upload does not hold a lock. Unused content is cleaned up (D106).
      const { sha256, sizeBytes } = await blobs.put(content);
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Publication" WHERE "id" = ${publicationId}::uuid FOR UPDATE`;
        await requireOpen(tx, publicationId);
        const where = { publicationId, path: { not: path } };
        const others = await tx.publishedFile.aggregate({ where, _count: true, _sum: { sizeBytes: true } });
        if (others._count >= MAX_SITE_FILES || (others._sum.sizeBytes ?? 0) + sizeBytes > MAX_SITE_BYTES) {
          throw new DomainError("LIMIT_REACHED", "The built app is too large");
        }
        await tx.publishedFile.upsert({
          where: { publicationId_path: { publicationId, path } },
          create: { publicationId, path, sha256, sizeBytes },
          update: { sha256, sizeBytes },
        });
      });
    },

    async finish(publicationId, result) {
      const { projectId } = await requireOpen(prisma, publicationId);
      if (result.status !== "built") {
        const output = result.status === "failed" ? result.output.toWellFormed().replaceAll("\0", "").trim() : "";
        await fail(publicationId, output || FAILED);
        return;
      }
      const index = { publicationId_path: { publicationId, path: "index.html" } };
      if (!(await prisma.publishedFile.findUnique({ where: index }))) {
        await fail(publicationId, "The build did not make a dist/index.html.");
        return;
      }
      await prisma.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        const { count } = await tx.publication.updateMany({
          where: { id: publicationId, endedAt: null },
          data: { status: "READY", endedAt: new Date() },
        });
        if (count === 0) throw notFound();
        await tx.project.update({ where: { id: projectId }, data: { livePublicationId: publicationId } });
        await tx.publication.deleteMany({ where: { projectId, id: { not: publicationId } } });
      });
      log.info({ publicationId }, "Published an app");
      await signals.send(topicOf(projectId));
    },

    async without(ids) {
      if (ids.length === 0) return [];
      const rows = await prisma.publication.findMany({
        where: { id: { in: ids }, endedAt: null, createdAt: { gt: new Date(Date.now() - TIMEOUT_MS) } },
        select: { id: true },
      });
      const open = new Set(rows.map(({ id }) => id));
      return ids.filter((id) => !open.has(id));
    },

    async read(siteName, path) {
      const project = await prisma.project.findUnique({ where: { siteName }, select: { livePublicationId: true } });
      const publicationId = project?.livePublicationId;
      if (!publicationId) throw new DomainError("NOT_FOUND", "There is no app at this address.");
      const asked = path.replace(/^\/+|\/+$/g, "");
      const isPage = !(asked.split("/").at(-1) ?? "").includes(".");
      // An address within the app, such as /settings, is for the app itself to make sense of.
      const paths = asked === "" ? ["index.html"] : isPage ? [asked, `${asked}/index.html`, "index.html"] : [asked];
      const found = await prisma.publishedFile.findMany({ where: { publicationId, path: { in: paths } } });
      const file = paths.map((one) => found.find((row) => row.path === one)).find((row) => row !== undefined);
      if (!file) throw new DomainError("NOT_FOUND", "Not found");
      return { path: file.path, sha256: file.sha256, content: await blobs.get(file.sha256) };
    },
  };
}
