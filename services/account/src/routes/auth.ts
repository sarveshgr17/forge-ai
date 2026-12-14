import {
  AppError,
  AuthResponseSchema,
  ErrorResponseSchema,
  LoginBodySchema,
  MeResponseSchema,
  PlanCodeSchema,
  SignupBodySchema,
} from "@forge/common";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { AccountDb } from "../db/index.js";
import { plans, subscriptions, users } from "../db/schema.js";
import { signAccessToken } from "../jwt.js";

// Pre-computed bcryptjs cost-10 hash so login for unknown emails does equal work (timing safety).
const DUMMY_PASSWORD_HASH = "$2b$10$CwTycUXWue0Thq9StjUM0uJ8dP4fS1Jxk7fT0u5v6n3Z6w3uQ3Y2O";

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: string; cause?: { code?: string } };
  return record.code === "23505" || record.cause?.code === "23505";
}

export function registerAuthRoutes(
  app: FastifyInstance,
  db: AccountDb,
  jwtSecret: string,
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.post(
    "/auth/signup",
    {
      schema: {
        body: SignupBodySchema,
        response: {
          201: AuthResponseSchema,
          400: ErrorResponseSchema,
          409: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const email = request.body.email.toLowerCase();
      const passwordHash = await bcrypt.hash(request.body.password, 10);

      let createdUser: { id: number; email: string; name: string };
      try {
        createdUser = await db.transaction(async (tx) => {
          const [freePlan] = await tx
            .select()
            .from(plans)
            .where(eq(plans.code, "FREE"))
            .limit(1);
          if (!freePlan) {
            throw new AppError(500, "INTERNAL", "FREE plan missing");
          }

          const [user] = await tx
            .insert(users)
            .values({
              email,
              name: request.body.name,
              passwordHash,
            })
            .returning({
              id: users.id,
              email: users.email,
              name: users.name,
            });
          if (!user) {
            throw new AppError(500, "INTERNAL", "Failed to create user");
          }

          await tx.insert(subscriptions).values({
            userId: user.id,
            planId: freePlan.id,
            status: "ACTIVE",
            currentPeriodEnd: null,
            providerSubscriptionId: null,
          });

          return user;
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new AppError(409, "EMAIL_TAKEN", "Email is already registered");
        }
        throw err;
      }

      const token = await signAccessToken(createdUser, jwtSecret);
      return reply.status(201).send({ token, user: createdUser });
    },
  );

  typed.post(
    "/auth/login",
    {
      schema: {
        body: LoginBodySchema,
        response: {
          200: AuthResponseSchema,
          401: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const email = request.body.email.toLowerCase();
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      const passwordMatches = await bcrypt.compare(
        request.body.password,
        user?.passwordHash ?? DUMMY_PASSWORD_HASH,
      );

      if (!user || !passwordMatches) {
        throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
      }

      const publicUser = { id: user.id, email: user.email, name: user.name };
      const token = await signAccessToken(publicUser, jwtSecret);
      return { token, user: publicUser };
    },
  );

  typed.get(
    "/auth/me",
    {
      schema: {
        response: {
          200: MeResponseSchema,
          401: ErrorResponseSchema,
          404: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const [row] = await db
        .select({
          userId: users.id,
          email: users.email,
          name: users.name,
          planCode: plans.code,
          planName: plans.name,
          dailyTokenLimit: plans.dailyTokenLimit,
          maxProjects: plans.maxProjects,
          status: subscriptions.status,
          currentPeriodEnd: subscriptions.currentPeriodEnd,
        })
        .from(users)
        .innerJoin(subscriptions, eq(subscriptions.userId, users.id))
        .innerJoin(plans, eq(plans.id, subscriptions.planId))
        .where(eq(users.id, request.userId))
        .limit(1);

      if (!row) {
        throw new AppError(404, "USER_NOT_FOUND", `User ${request.userId} not found`);
      }

      return {
        user: { id: row.userId, email: row.email, name: row.name },
        plan: {
          code: PlanCodeSchema.parse(row.planCode),
          name: row.planName,
          dailyTokenLimit: row.dailyTokenLimit,
          maxProjects: row.maxProjects,
        },
        subscription: {
          status: row.status,
          currentPeriodEnd: row.currentPeriodEnd ? row.currentPeriodEnd.toISOString() : null,
        },
      };
    },
  );
}
