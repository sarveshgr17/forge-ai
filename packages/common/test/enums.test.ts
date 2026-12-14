import { describe, expect, test } from "vitest";
import {
  ChatEventStatusSchema,
  ChatEventTypeSchema,
  ChatMessageStatusSchema,
  ChatRoleSchema,
  ErrorCodeSchema,
  MessagePhaseSchema,
  PlanCodeSchema,
  PreviewStatusSchema,
  RoleSchema,
  SubscriptionStatusSchema,
} from "../src/index.js";

describe("enums", () => {
  test("§7/§8.5 enums validate all spec-defined values and reject unknown values", () => {
    expect(RoleSchema.options).toEqual(["OWNER", "EDITOR", "VIEWER"]);
    expect(PlanCodeSchema.options).toEqual(["FREE", "PRO"]);
    expect(SubscriptionStatusSchema.options).toEqual(["ACTIVE", "CANCELED", "PAST_DUE"]);
    expect(PreviewStatusSchema.options).toEqual(["STARTING", "RUNNING", "FAILED", "STOPPED"]);
    expect(ChatRoleSchema.options).toEqual(["USER", "ASSISTANT"]);
    expect(ChatMessageStatusSchema.options).toEqual(["STREAMING", "COMPLETE", "FAILED"]);
    expect(ChatEventTypeSchema.options).toEqual(["THOUGHT", "MESSAGE", "TOOL_LOG", "FILE_EDIT"]);
    expect(ChatEventStatusSchema.options).toEqual(["PENDING", "CONFIRMED", "FAILED"]);
    expect(MessagePhaseSchema.options).toEqual(["start", "planning", "completed"]);

    expect(ErrorCodeSchema.options).toEqual([
      "VALIDATION_FAILED",
      "INVALID_PATH",
      "FILE_TOO_LARGE",
      "UNAUTHENTICATED",
      "INVALID_CREDENTIALS",
      "FORBIDDEN",
      "PROJECT_LIMIT_REACHED",
      "PROJECT_NOT_FOUND",
      "FILE_NOT_FOUND",
      "USER_NOT_FOUND",
      "NOT_FOUND",
      "EMAIL_TAKEN",
      "ALREADY_MEMBER",
      "CANNOT_CHANGE_OWNER",
      "USAGE_LIMIT_REACHED",
      "RATE_LIMITED",
      "NO_RUNNER_CAPACITY",
      "UPSTREAM_UNAVAILABLE",
      "INTERNAL",
    ]);

    expect(() => RoleSchema.parse("ADMIN")).toThrow();
  });
});
