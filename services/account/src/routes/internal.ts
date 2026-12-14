import {
  AppError,
  ErrorResponseSchema,
  InternalLookupQuerySchema,
  InternalPlanResponseSchema,
  InternalUserIdParamsSchema,
  InternalUserSchema,
  InternalUsersBatchQuerySchema,
  InternalUsersBatchResponseSchema,
  PlanCodeSchema,
} from "@forge/common";
import { eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { AccountDb } from "../db/index.js";
import { plans, subscriptions, users } from "../db/schema.js";

export function registerInternalRoutes(app: FastifyInstance, db: AccountDb): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/internal/users/:id/plan",
    {
      schema: {
        params: InternalUserIdParamsSchema,
        response: {
          200: InternalPlanResponseSchema,
          404: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const [row] = await db
        .select({
          planCode: plans.code,
          dailyTokenLimit: plans.dailyTokenLimit,
          maxProjects: plans.maxProjects,
        })
        .from(subscriptions)
        .innerJoin(plans, eq(plans.id, subscriptions.planId))
        .where(eq(subscriptions.userId, request.params.id))
        .limit(1);

      if (!row) {
        throw new AppError(404, "USER_NOT_FOUND", `User ${request.params.id} not found`);
      }

      return {
        planCode: PlanCodeSchema.parse(row.planCode),
        dailyTokenLimit: row.dailyTokenLimit,
        maxProjects: row.maxProjects,
      };
    },
  );

  typed.get(
    "/internal/users/lookup",
    {
      schema: {
        querystring: InternalLookupQuerySchema,
        response: {
          200: InternalUserSchema,
          404: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const email = request.query.email.toLowerCase();
      const [user] = await db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (!user) {
        throw new AppError(404, "USER_NOT_FOUND", `User ${email} not found`);
      }
      return user;
    },
  );

  typed.get(
    "/internal/users",
    {
      schema: {
        querystring: InternalUsersBatchQuerySchema,
        response: {
          200: InternalUsersBatchResponseSchema,
          400: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const rows = await db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(inArray(users.id, request.query.ids));

      const byId = new Map(rows.map((u) => [u.id, u]));
      return request.query.ids.flatMap((id) => {
        const user = byId.get(id);
        return user ? [user] : [];
      });
    },
  );
}
