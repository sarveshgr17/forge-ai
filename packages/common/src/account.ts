import { z } from "zod";
import { PlanCodeSchema, SubscriptionStatusSchema } from "./enums.js";

export const SignupBodySchema = z.object({
  email: z.string().trim().email(),
  name: z.string().trim().min(1).max(60),
  password: z.string().min(8).max(72),
});
export type SignupBody = z.infer<typeof SignupBodySchema>;

export const LoginBodySchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(72),
});
export type LoginBody = z.infer<typeof LoginBodySchema>;

export const UserSchema = z.object({
  id: z.number().int().positive(),
  email: z.string().email(),
  name: z.string().min(1).max(60),
});
export type User = z.infer<typeof UserSchema>;

export const AuthResponseSchema = z.object({
  token: z.string(),
  user: UserSchema,
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

export const PlanSummarySchema = z.object({
  code: PlanCodeSchema,
  name: z.string(),
  dailyTokenLimit: z.number().int().nonnegative(),
  maxProjects: z.number().int().nonnegative(),
});
export type PlanSummary = z.infer<typeof PlanSummarySchema>;

export const SubscriptionSummarySchema = z.object({
  status: SubscriptionStatusSchema,
  currentPeriodEnd: z.string().datetime().nullable(),
});
export type SubscriptionSummary = z.infer<typeof SubscriptionSummarySchema>;

export const MeResponseSchema = z.object({
  user: UserSchema,
  plan: PlanSummarySchema,
  subscription: SubscriptionSummarySchema,
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const InternalPlanResponseSchema = z.object({
  planCode: PlanCodeSchema,
  dailyTokenLimit: z.number().int().nonnegative(),
  maxProjects: z.number().int().nonnegative(),
});
export type InternalPlanResponse = z.infer<typeof InternalPlanResponseSchema>;

export const InternalUserSchema = UserSchema;
export type InternalUser = z.infer<typeof InternalUserSchema>;

export const InternalUserIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const InternalLookupQuerySchema = z.object({
  email: z.string().trim().email(),
});

export const InternalUsersBatchQuerySchema = z.object({
  ids: z
    .string()
    .min(1)
    .transform((raw, ctx) => {
      const parts = raw.split(",");
      if (parts.length === 0 || parts.length > 100) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "ids must contain between 1 and 100 entries",
        });
        return z.NEVER;
      }
      const parsed: number[] = [];
      for (const part of parts) {
        if (!/^[1-9]\d*$/.test(part)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "ids must be positive integers",
          });
          return z.NEVER;
        }
        parsed.push(Number(part));
      }
      return parsed;
    }),
});

export const InternalUsersBatchResponseSchema = z.array(InternalUserSchema);
export type InternalUsersBatchResponse = z.infer<typeof InternalUsersBatchResponseSchema>;
