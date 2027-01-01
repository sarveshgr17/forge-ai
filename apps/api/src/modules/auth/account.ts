import {
  type ChangeEmailInput,
  type ChangePasswordInput,
  DomainError,
  type ResetPasswordInput,
  type SavedPreferences,
  savedPreferencesSchema,
  type UpdateAccountInput,
  type User,
} from "@forge/shared";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import { Prisma, type User as UserRow } from "../../generated/prisma/client.ts";
import type { Mail, Mailer } from "../../lib/mailer.ts";
import type { PrismaClient } from "../../lib/prisma.ts";
import { lockUser, QUEUEING } from "../billing/quota.ts";
import { lockProject } from "../projects/lock.ts";
import type { Sandboxes } from "../projects/sandboxes.ts";
import { createEmailToken, takeEmailToken } from "./email-tokens.ts";
import * as emails from "./emails.ts";
import { hashPassword, verifyPassword } from "./password.ts";
import { emailTaken, isTaken, toUser } from "./service.ts";
import { hashRefreshToken } from "./tokens.ts";

/** Between two emails of a kind to one user, so that nobody can fill somebody's inbox. */
const PAUSE_S = 60;

export interface Accounts {
  /** False if this server sends no email, in which case nobody has to confirm their address. */
  hasEmail: boolean;
  /** Throws unless the user has confirmed their address. */
  requireVerified: (userId: string) => Promise<void>;
  /** Does not wait for the email, and never fails. */
  welcome: (user: User) => void;
  resend: (userId: string) => Promise<void>;
  confirm: (token: string) => Promise<void>;
  /** Tells the caller nothing, not even by the time it takes: anybody can ask this. */
  forgot: (email: string) => void;
  reset: (input: ResetPasswordInput) => Promise<void>;

  rename: (userId: string, input: UpdateAccountInput) => Promise<User>;
  changeEmail: (userId: string, input: ChangeEmailInput) => Promise<void>;
  /** Signs out all other devices. `refreshToken` is this one's. */
  changePassword: (userId: string, input: ChangePasswordInput, refreshToken: string | undefined) => Promise<void>;
  signOutOthers: (userId: string, refreshToken: string | undefined) => Promise<void>;
  remove: (userId: string, password: string) => Promise<void>;

  preferences: (userId: string) => Promise<SavedPreferences>;
  savePreferences: (userId: string, changes: SavedPreferences) => Promise<SavedPreferences>;

  /** Waits for the emails that are on their way. */
  close: () => Promise<void>;
}

export function createAccounts(
  {
    prisma,
    redis,
    sandboxes,
    log,
  }: { prisma: PrismaClient; redis: Redis; sandboxes: Sandboxes; log: FastifyBaseLogger },
  { mailer, webOrigin }: { mailer: Mailer | undefined; webOrigin: string },
): Accounts {
  const underWay = new Set<Promise<void>>();

  /** After `#`, which browsers send to no server, so that a token is in no log. */
  const linkTo = (page: string, token: string) => `${webOrigin}/${page}#${token}`;

  /** Runs `work` without anybody waiting for it. */
  function inBackground(what: string, work: () => Promise<void>): void {
    const run = work()
      .catch((error: unknown) => { log.error({ err: error }, `Could not send an email: ${what}`); })
      .finally(() => { underWay.delete(run); });
    underWay.add(run);
  }

  const notify = (what: string, mail: Mail) => {
    if (mailer) inBackground(what, () => mailer.send(mail));
  };

  function requireMailer(): Mailer {
    if (!mailer) throw new DomainError("SERVICE_UNAVAILABLE", "This server is not set up to send email");
    return mailer;
  }

  /** True once per pause. */
  const mayEmail = async (kind: string, userId: string) =>
    (await redis.set(`forge:email:${kind}:${userId}`, "", "EX", PAUSE_S, "NX")) !== null;

  async function requirePause(kind: string, userId: string): Promise<void> {
    if (await mayEmail(kind, userId)) return;
    throw new DomainError("RATE_LIMITED", "We just sent you an email. Wait a minute before you ask for another.");
  }

  async function sendVerification(user: Pick<UserRow, "id" | "email" | "name">): Promise<void> {
    const { id: userId, email, name } = user;
    const token = await prisma.$transaction((tx) => createEmailToken(tx, { userId, kind: "VERIFY_EMAIL", email }));
    await requireMailer().send({ to: email, ...emails.verifyEmail(name, linkTo("verify-email", token)) });
  }

  const getUser = (userId: string) => prisma.user.findUniqueOrThrow({ where: { id: userId } });

  /** 403 and not 401, which would make the web app think that its access token has expired. */
  async function requirePassword(userId: string, password: string): Promise<UserRow> {
    const user = await getUser(userId);
    if (!(await verifyPassword(user.passwordHash, password))) {
      throw new DomainError("FORBIDDEN", "Wrong password");
    }
    return user;
  }

  /** Access tokens cannot be taken back, so other devices are out within 15 minutes (D19). */
  async function revokeSessions(
    tx: Prisma.TransactionClient,
    userId: string,
    keep: string | undefined,
  ): Promise<void> {
    await lockUser(tx, userId); // see lockToken in service.ts
    const current = keep === undefined
      ? null
      : await tx.refreshToken.findUnique({ where: { tokenHash: hashRefreshToken(keep), userId } });
    await tx.refreshToken.updateMany({
      where: { userId, revokedAt: null, ...(current && { familyId: { not: current.familyId } }) },
      data: { revokedAt: new Date() },
    });
  }

  /** The projects that nobody would own without this user. */
  async function onlyOwned(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
    const rows = await tx.project.findMany({
      where: {
        members: { some: { userId, role: "OWNER" }, none: { role: "OWNER", userId: { not: userId } } },
      },
      select: { id: true },
    });
    return rows.map(({ id }) => id);
  }

  return {
    hasEmail: mailer !== undefined,

    async requireVerified(userId) {
      if (!mailer) return;
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { emailVerifiedAt: true } });
      if (user?.emailVerifiedAt) return;
      throw new DomainError("EMAIL_NOT_VERIFIED", "Confirm your email address first. We sent you a link.");
    },

    welcome(user) {
      if (mailer) inBackground("verify", () => sendVerification(user));
    },

    async resend(userId) {
      requireMailer();
      const user = await getUser(userId);
      if (user.emailVerifiedAt) return;
      await requirePause("verify", userId);
      try {
        await sendVerification(user);
      } catch (cause) {
        await redis.del(`forge:email:verify:${userId}`);
        throw new DomainError("SERVICE_UNAVAILABLE", "The email could not be sent. Try again.", { cause });
      }
    },

    async confirm(token) {
      const changed = await prisma.$transaction(async (tx) => {
        const { kind, userId, email } = await takeEmailToken(tx, token, ["VERIFY_EMAIL", "CHANGE_EMAIL"]);
        if (kind === "VERIFY_EMAIL") {
          // The address may have been changed since.
          await tx.user.updateMany({ where: { id: userId, email }, data: { emailVerifiedAt: new Date() } });
          return undefined;
        }
        const before = await tx.user.findUniqueOrThrow({ where: { id: userId } });
        await tx.user.update({ where: { id: userId }, data: { email, emailVerifiedAt: new Date() } });
        // Links that went to the old address.
        await tx.emailToken.deleteMany({ where: { userId } });
        return { before, email };
      }).catch((cause: unknown) => {
        throw isTaken(cause) ? emailTaken(cause) : cause;
      });
      if (!changed) return;
      const { before, email } = changed;
      if (before.email !== email) {
        notify("changed", { to: before.email, ...emails.emailChanged(before.name, email) });
      }
    },

    forgot(email) {
      const { send } = requireMailer();
      inBackground("reset", async () => {
        const user = await prisma.user.findUnique({ where: { email } });
        if (!user || !(await mayEmail("reset", user.id))) return;
        const request = { userId: user.id, kind: "RESET_PASSWORD", email } as const;
        const token = await prisma.$transaction((tx) => createEmailToken(tx, request));
        await send({ to: email, ...emails.resetPassword(user.name, linkTo("reset-password", token)) });
      });
    },

    async reset({ token, password }) {
      const passwordHash = await hashPassword(password);
      const user = await prisma.$transaction(async (tx) => {
        const { userId, email } = await takeEmailToken(tx, token, ["RESET_PASSWORD"]);
        await revokeSessions(tx, userId, undefined);
        await tx.emailToken.deleteMany({
          where: { userId, kind: { in: ["RESET_PASSWORD", "CHANGE_EMAIL"] } },
        });
        // Whoever opened the link reads this inbox.
        await tx.user.updateMany({
          where: { id: userId, email, emailVerifiedAt: null },
          data: { emailVerifiedAt: new Date() },
        });
        return tx.user.update({ where: { id: userId }, data: { passwordHash } });
      });
      notify("password", { to: user.email, ...emails.passwordChanged(user.name) });
    },

    async rename(userId, { name }) {
      return toUser(await prisma.user.update({ where: { id: userId }, data: { name } }));
    },

    async changeEmail(userId, { email, password }) {
      const user = await requirePassword(userId, password);
      if (email === user.email) throw new DomainError("VALIDATION_FAILED", "This is your address already");
      if (await prisma.user.findUnique({ where: { email } })) throw emailTaken();
      const { send } = requireMailer();
      await requirePause("change", userId);
      const request = { userId, kind: "CHANGE_EMAIL", email } as const;
      const token = await prisma.$transaction((tx) => createEmailToken(tx, request));
      try {
        await send({ to: email, ...emails.changeEmail(user.name, linkTo("verify-email", token)) });
      } catch (cause) {
        await redis.del(`forge:email:change:${userId}`);
        throw new DomainError("SERVICE_UNAVAILABLE", "The email could not be sent. Try again.", { cause });
      }
    },

    async changePassword(userId, { currentPassword, newPassword }, refreshToken) {
      const user = await requirePassword(userId, currentPassword);
      const passwordHash = await hashPassword(newPassword);
      await prisma.$transaction(async (tx) => {
        await revokeSessions(tx, userId, refreshToken);
        await tx.user.update({ where: { id: userId }, data: { passwordHash } });
        await tx.emailToken.deleteMany({
          where: { userId, kind: { in: ["RESET_PASSWORD", "CHANGE_EMAIL"] } },
        });
      });
      notify("password", { to: user.email, ...emails.passwordChanged(user.name) });
    },

    signOutOthers: (userId, refreshToken) =>
      prisma.$transaction((tx) => revokeSessions(tx, userId, refreshToken)),

    async remove(userId, password) {
      await requirePassword(userId, password);
      const running = await prisma.$transaction(async (tx) => {
        await lockUser(tx, userId);
        // Matches stripe.ts locking direction (User -> Subscription), so concurrent webhooks serialize cleanly.
        const [subscription] = await tx.$queryRaw<{ plan: string; cancelAtPeriodEnd: boolean }[]>`
          SELECT "plan", "cancelAtPeriodEnd" FROM "Subscription"
          WHERE "userId" = ${userId}::uuid FOR UPDATE`;
        if (subscription && subscription.plan !== "FREE" && !subscription.cancelAtPeriodEnd) {
          throw new DomainError("ALREADY_SUBSCRIBED", "Cancel your plan first, so that you are not charged again.");
        }
        const related = await tx.project.findMany({
          where: {
            OR: [
              { members: { some: { userId, role: "OWNER" } } },
              { sandboxes: { some: { userId } } },
            ],
          },
          select: { id: true },
          orderBy: { id: "asc" },
        });
        for (const { id } of related) await lockProject(tx, id);
        const soloIds = await onlyOwned(tx, userId);
        const sessions = await tx.sandboxSession.findMany({
          where: { endedAt: null, OR: [{ userId }, { projectId: { in: soloIds } }] },
        });
        if (soloIds.length > 0) {
          await tx.project.deleteMany({ where: { id: { in: soloIds } } });
        }
        // D114: shared projects survive. Drop this user's live and historical sessions
        // before deleting their account (the deployer FK is required).
        await tx.sandboxSession.deleteMany({ where: { userId } });
        await tx.user.delete({ where: { id: userId } });
        return sessions;
      }, QUEUEING);
      await Promise.all(running.map((session) => sandboxes.remove(session)));
    },

    async preferences(userId) {
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { preferences: true } });
      return savedPreferencesSchema.catch({}).parse(user?.preferences ?? {});
    },

    async savePreferences(userId, changes) {
      return prisma.$transaction(async (tx) => {
        await lockUser(tx, userId); // two tabs may save different ones at once
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { preferences: true } });
        const preferences = { ...savedPreferencesSchema.catch({}).parse(user.preferences ?? {}), ...changes };
        await tx.user.update({ where: { id: userId }, data: { preferences } });
        return preferences;
      });
    },

    async close() {
      await Promise.all(underWay);
      mailer?.close();
    },
  };
}
