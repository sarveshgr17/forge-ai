import { describe, expect, test } from "vitest";
import {
  AuthResponseSchema,
  InternalPlanResponseSchema,
  InternalUsersBatchQuerySchema,
  LoginBodySchema,
  MeResponseSchema,
  SignupBodySchema,
} from "../src/index.js";

describe("account schemas", () => {
  test("§8.1/§8.3 account schemas validate signup, login, me, and internal contracts", () => {
    expect(
      SignupBodySchema.parse({
        email: " Alice@Example.COM ",
        name: "Alice",
        password: "password123",
      }),
    ).toEqual({
      email: "Alice@Example.COM",
      name: "Alice",
      password: "password123",
    });

    expect(() =>
      SignupBodySchema.parse({ email: "a@b.com", name: "A", password: "short" }),
    ).toThrow();
    expect(() =>
      SignupBodySchema.parse({ email: "a@b.com", name: "A", password: "x".repeat(73) }),
    ).toThrow();

    expect(
      LoginBodySchema.parse({ email: "a@b.com", password: "password123" }),
    ).toEqual({ email: "a@b.com", password: "password123" });

    expect(
      AuthResponseSchema.parse({
        token: "jwt-token",
        user: { id: 1, email: "a@b.com", name: "Alice" },
      }).user.id,
    ).toBe(1);

    expect(
      MeResponseSchema.parse({
        user: { id: 1, email: "a@b.com", name: "Alice" },
        plan: { code: "FREE", name: "Free", dailyTokenLimit: 50000, maxProjects: 3 },
        subscription: { status: "ACTIVE", currentPeriodEnd: null },
      }).plan.code,
    ).toBe("FREE");

    expect(
      InternalPlanResponseSchema.parse({
        planCode: "PRO",
        dailyTokenLimit: 500000,
        maxProjects: 25,
      }).planCode,
    ).toBe("PRO");

    expect(InternalUsersBatchQuerySchema.parse({ ids: "1,2,3" }).ids).toEqual([1, 2, 3]);
    expect(() => InternalUsersBatchQuerySchema.parse({ ids: "" })).toThrow();
    expect(() => InternalUsersBatchQuerySchema.parse({ ids: "1,abc" })).toThrow();
    expect(() =>
      InternalUsersBatchQuerySchema.parse({
        ids: Array.from({ length: 101 }, (_, i) => i + 1).join(","),
      }),
    ).toThrow();
  });
});
