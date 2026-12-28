import { createHash, randomBytes } from "node:crypto";
import {
  APP_SESSION_TTL_S,
  type AppRecordInfo,
  type AppUserInfo,
  type Collections,
  type CollectionAccess,
  collectionNameSchema,
  DATA_FILE,
  dataFileSchema,
  type DataOverview,
  type DataRecord,
  type DataUser,
  DomainError,
  type ListRecordsInput,
} from "@forge/shared";
import type { Redis } from "ioredis";
import type { AppEnvironment, AppRecord, AppUser } from "../../generated/prisma/client.ts";
import { Prisma } from "../../generated/prisma/client.ts";
import type { PrismaClient } from "../../lib/prisma.ts";
import type { BlobStore } from "../../lib/s3.ts";
import { hashPassword, verifyPassword } from "../auth/password.ts";

/** For each app, separately for its preview and for the published one. */
export const MAX_RECORDS = 10_000;
export const MAX_RECORD_BYTES = 64 * 1024;
export const MAX_DATA_BYTES = 20 * 1024 * 1024;
export const MAX_APP_USERS = 1000;
const REQUESTS_PER_MINUTE = 600;
/** Checking a password is slow on purpose, so these are the expensive ones. */
const SIGN_INS_PER_MINUTE = 60;
const SIGN_INS_PER_EMAIL = 10;

const PAGE = 50;

/** Whose data a request is about. Comes from the address, never from what the app sends. */
export interface App {
  projectId: string;
  environment: AppEnvironment;
  collections: Collections;
}

export interface Credentials {
  email: string;
  password: string;
}

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const toUser = ({ id, email, name }: AppUser): AppUserInfo => ({ id, email, name });

const signInFirst = () => new DomainError("UNAUTHENTICATED", "Sign in first");
const noRecord = () => new DomainError("NOT_FOUND", "This item does not exist");

/** Size in bytes. Refuses what Postgres cannot store. */
function sizeOf(data: object): number {
  const text = JSON.stringify(data);
  // Pairs of surrogates are written as they are, so an escaped one stands alone.
  if (/\\u(?:0000|d[89a-f])/i.test(text)) {
    throw new DomainError("VALIDATION_FAILED", "The data contains characters that cannot be stored");
  }
  const size = Buffer.byteLength(text);
  if (size > MAX_RECORD_BYTES) {
    throw new DomainError("LIMIT_REACHED", `An item can have ${String(MAX_RECORD_BYTES / 1024)} KB at most`);
  }
  return size;
}

export type AppData = ReturnType<typeof createAppData>;

export function createAppData({ prisma, redis, blobs }: { prisma: PrismaClient; redis: Redis; blobs: BlobStore }) {
  /** By hash, so that an entry is never out of date. */
  const parsed = new Map<string, Collections>();

  async function readCollections(snapshotId: string | null | undefined): Promise<Collections | undefined> {
    if (!snapshotId) return undefined;
    const file = await prisma.snapshotFile.findUnique({
      where: { snapshotId_path: { snapshotId, path: DATA_FILE } },
    });
    if (!file) return undefined;
    const known = parsed.get(file.sha256);
    if (known) return known;
    let content: unknown;
    try {
      content = JSON.parse((await blobs.get(file.sha256)).toString("utf8"));
    } catch (cause) {
      if (!(cause instanceof SyntaxError)) throw cause;
    }
    const result = dataFileSchema.safeParse(content);
    if (!result.success) throw new DomainError("VALIDATION_FAILED", `${DATA_FILE} is not valid`);
    const { collections } = result.data;
    if (parsed.size >= 500) parsed.clear();
    parsed.set(file.sha256, collections);
    return collections;
  }

  /** The versions whose collections count: the newest in previews, and what is live. */
  async function snapshotOf(where: Prisma.ProjectWhereUniqueInput, environment: AppEnvironment) {
    const project = await prisma.project.findUnique({
      where,
      select: { id: true, headSnapshotId: true, livePublication: { select: { snapshotId: true } } },
    });
    if (!project) return undefined;
    const { id: projectId, headSnapshotId, livePublication } = project;
    return { projectId, snapshotId: environment === "LIVE" ? livePublication?.snapshotId : headSnapshotId };
  }

  async function limit(key: string, max: number): Promise<void> {
    const name = `forge:app-limit:${key}:${String(Math.floor(Date.now() / 60_000))}`;
    const [[, count] = []] = (await redis.multi().incr(name).expire(name, 120).exec()) ?? [];
    if (Number(count) > max) throw new DomainError("RATE_LIMITED", "Too many requests. Try again in a minute.");
  }

  async function limitSignIns({ projectId, environment }: App, email: string): Promise<void> {
    const app = `sign-in:${environment}:${projectId}`;
    await limit(app, SIGN_INS_PER_MINUTE);
    await limit(`${app}:${hashOf(email)}`, SIGN_INS_PER_EMAIL);
  }

  /** Everything that makes an app's data grow happens one at a time, so that the limits hold. */
  async function lockData(tx: Prisma.TransactionClient, { projectId, environment }: App): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${projectId}:${environment}`}, 0))`;
  }

  async function requireRoom(tx: Prisma.TransactionClient, app: App, more: { items: number; bytes: number }) {
    const { projectId, environment } = app;
    const used = await tx.appRecord.aggregate({
      where: { projectId, environment },
      _count: true,
      _sum: { sizeBytes: true },
    });
    if (used._count + more.items > MAX_RECORDS || (used._sum.sizeBytes ?? 0) + more.bytes > MAX_DATA_BYTES) {
      throw new DomainError("LIMIT_REACHED", "The database of this app is full");
    }
  }

  async function startSession(user: AppUser): Promise<{ user: AppUserInfo; token: string }> {
    const token = randomBytes(32).toString("base64url");
    await prisma.appSession.create({
      data: {
        appUserId: user.id,
        tokenHash: hashOf(token),
        expiresAt: new Date(Date.now() + APP_SESSION_TTL_S * 1000),
      },
    });
    return { user: toUser(user), token };
  }

  function accessOf({ collections }: App, name: string): CollectionAccess {
    const isName = collectionNameSchema.safeParse(name).success;
    const collection = isName && Object.hasOwn(collections, name) ? collections[name] : undefined;
    if (!collection) throw new DomainError("NOT_FOUND", `This app has no collection "${name}"`);
    return collection.access;
  }

  /** Which items a caller may read. */
  function readable(app: App, name: string, user: AppUser | undefined): Prisma.AppRecordWhereInput {
    const access = accessOf(app, name);
    if (access === "inbox") throw new DomainError("FORBIDDEN", "Only the owner of this app can read these");
    if (access !== "public" && !user) throw signInFirst();
    const { projectId, environment } = app;
    const where = { projectId, environment, collection: name };
    return access === "private" && user ? { ...where, ownerId: user.id } : where;
  }

  const WITH_OWNER = { owner: { select: { name: true, email: true } } } as const;
  const toRecord = (
    row: AppRecord & { owner: { name: string } | null },
    user: AppUser | undefined,
  ): AppRecordInfo => ({
    id: row.id,
    data: row.data as Record<string, unknown>,
    ownerId: row.ownerId,
    ownerName: row.owner?.name ?? null,
    isMine: user !== undefined && row.ownerId === user.id,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });

  /** Finds an item that the caller may change, and keeps others from changing it meanwhile. */
  async function lockRecord(
    tx: Prisma.TransactionClient,
    app: App,
    { name, id, user }: { name: string; id: string; user: AppUser | undefined },
  ): Promise<AppRecord> {
    const where = readable(app, name, user);
    if (!user) throw signInFirst();
    await tx.$queryRaw`SELECT 1 FROM "AppRecord" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const row = await tx.appRecord.findFirst({ where: { ...where, id } });
    if (!row) throw noRecord();
    if (row.ownerId !== user.id && accessOf(app, name) !== "team") {
      throw new DomainError("FORBIDDEN", "Only the person who added this can change it");
    }
    return row;
  }

  return {
    /** The app at an address. Counts the request. */
    async open(environment: AppEnvironment, name: string): Promise<App> {
      const where = environment === "LIVE" ? { siteName: name } : { previewSlug: name };
      const found = await snapshotOf(where, environment);
      if (!found?.snapshotId) throw new DomainError("NOT_FOUND", "There is no app at this address");
      const { projectId, snapshotId } = found;
      await limit(`${environment}:${projectId}`, REQUESTS_PER_MINUTE);
      const collections = await readCollections(snapshotId);
      if (!collections) throw new DomainError("NOT_FOUND", `This app has no database, because it has no ${DATA_FILE}`);
      return { projectId, environment, collections };
    },

    /** Who a session belongs to, within this app only. */
    async userOf({ projectId, environment }: App, token: string | undefined): Promise<AppUser | undefined> {
      if (!token) return undefined;
      const session = await prisma.appSession.findFirst({
        where: { tokenHash: hashOf(token), expiresAt: { gt: new Date() }, user: { projectId, environment } },
        include: { user: true },
      });
      return session?.user;
    },

    describe: (user: AppUser | undefined) => (user ? toUser(user) : null),

    async signUp(app: App, { email, password, name }: Credentials & { name?: string | undefined }) {
      await limitSignIns(app, email);
      const { projectId, environment } = app;
      const passwordHash = await hashPassword(password);
      const user = await prisma.$transaction(async (tx) => {
        await lockData(tx, app);
        const where = { projectId, environment };
        if (await tx.appUser.findFirst({ where: { ...where, email } })) {
          throw new DomainError("EMAIL_TAKEN", "There is already an account with this email");
        }
        if ((await tx.appUser.count({ where })) >= MAX_APP_USERS) {
          throw new DomainError("LIMIT_REACHED", "This app cannot take more accounts");
        }
        const shown = name ?? email.slice(0, email.lastIndexOf("@")).slice(0, 50);
        return tx.appUser.create({ data: { ...where, email, name: shown, passwordHash } });
      });
      return startSession(user);
    },

    async signIn(app: App, { email, password }: Credentials) {
      await limitSignIns(app, email);
      const { projectId, environment } = app;
      const user = await prisma.appUser.findUnique({
        where: { projectId_environment_email: { projectId, environment, email } },
      });
      const isValid = await verifyPassword(user?.passwordHash, password);
      if (!user || !isValid) throw new DomainError("INVALID_CREDENTIALS", "Wrong email or password");
      return startSession(user);
    },

    async signOut(token: string | undefined): Promise<void> {
      if (token) await prisma.appSession.deleteMany({ where: { tokenHash: hashOf(token) } });
    },

    async list(app: App, name: string, user: AppUser | undefined, { before, limit: take }: ListRecordsInput) {
      const rows = await prisma.appRecord.findMany({
        where: { ...readable(app, name, user), ...(before !== undefined && { id: { lt: before } }) },
        include: WITH_OWNER,
        orderBy: { id: "desc" },
        take,
      });
      return rows.map((row) => toRecord(row, user));
    },

    async add(app: App, name: string, user: AppUser | undefined, data: Record<string, unknown>) {
      if (accessOf(app, name) !== "inbox" && !user) throw signInFirst();
      const { projectId, environment } = app;
      const sizeBytes = sizeOf(data);
      const row = await prisma.$transaction(async (tx) => {
        await lockData(tx, app);
        await requireRoom(tx, app, { items: 1, bytes: sizeBytes });
        return tx.appRecord.create({
          data: {
            projectId, environment, collection: name, ownerId: user?.id ?? null, sizeBytes,
            data: data as Prisma.InputJsonObject,
          },
          include: WITH_OWNER,
        });
      });
      return toRecord(row, user);
    },

    /** Changes only the fields that `changes` has. */
    async update(app: App, target: { name: string; id: string; user: AppUser | undefined }, changes: Record<string, unknown>) {
      const row = await prisma.$transaction(async (tx) => {
        await lockData(tx, app);
        const { id, data: old, sizeBytes: before } = await lockRecord(tx, app, target);
        const data = { ...(old as Record<string, unknown>), ...changes };
        const sizeBytes = sizeOf(data);
        if (sizeBytes > before) await requireRoom(tx, app, { items: 0, bytes: sizeBytes - before });
        return tx.appRecord.update({
          where: { id },
          data: { data: data as Prisma.InputJsonObject, sizeBytes },
          include: WITH_OWNER,
        });
      });
      return toRecord(row, target.user);
    },

    async remove(app: App, target: { name: string; id: string; user: AppUser | undefined }): Promise<void> {
      await prisma.$transaction(async (tx) => {
        const { id } = await lockRecord(tx, app, target);
        await tx.appRecord.delete({ where: { id } });
      });
    },

    // For the owner of the project.

    async overview(projectId: string, environment: AppEnvironment): Promise<DataOverview> {
      const found = await snapshotOf({ id: projectId }, environment);
      const where = { projectId, environment };
      const [collections, groups, users, total] = await Promise.all([
        // The Data tab must open even if the file is broken.
        readCollections(found?.snapshotId).catch((error: unknown) => {
          if (error instanceof DomainError && error.code === "VALIDATION_FAILED") return undefined;
          throw error;
        }),
        prisma.appRecord.groupBy({ by: ["collection"], where, _count: true }),
        prisma.appUser.count({ where }),
        prisma.appRecord.aggregate({ where, _sum: { sizeBytes: true } }),
      ]);
      const counts = new Map(groups.map(({ collection, _count }) => [collection, _count]));
      const names = [...new Set([...Object.keys(collections ?? {}), ...counts.keys()])].sort();
      return {
        isEnabled: collections !== undefined,
        collections: names.map((name) => ({
          name,
          access: collections?.[name]?.access ?? null,
          count: counts.get(name) ?? 0,
        })),
        users,
        usedBytes: total._sum.sizeBytes ?? 0,
        limitBytes: MAX_DATA_BYTES,
      };
    },

    async records(
      projectId: string,
      { environment, collection, before }: { environment: AppEnvironment; collection: string; before?: string | undefined },
    ): Promise<DataRecord[]> {
      const rows = await prisma.appRecord.findMany({
        where: { projectId, environment, collection, ...(before !== undefined && { id: { lt: before } }) },
        include: WITH_OWNER,
        orderBy: { id: "desc" },
        take: PAGE,
      });
      return rows.map(({ id, data, owner, createdAt }) => ({
        id, data, ownerEmail: owner?.email ?? null, createdAt: createdAt.toISOString(),
      }));
    },

    async users(projectId: string, environment: AppEnvironment): Promise<DataUser[]> {
      const rows = await prisma.appUser.findMany({ where: { projectId, environment }, orderBy: { id: "desc" } });
      return rows.map((user) => ({ ...toUser(user), createdAt: user.createdAt.toISOString() }));
    },

    async deleteRecord(projectId: string, id: string): Promise<void> {
      await prisma.appRecord.deleteMany({ where: { projectId, id } });
    },

    /** With everything that the person added. */
    async deleteUser(projectId: string, id: string): Promise<void> {
      await prisma.appUser.deleteMany({ where: { projectId, id } });
    },

    async clear(projectId: string, { environment, collection }: { environment: AppEnvironment; collection: string }) {
      await prisma.appRecord.deleteMany({ where: { projectId, environment, collection } });
    },
  };
}
