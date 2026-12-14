import { z } from "zod";

export const RoleSchema = z.enum(["OWNER", "EDITOR", "VIEWER"]);
export type Role = z.infer<typeof RoleSchema>;

export const PlanCodeSchema = z.enum(["FREE", "PRO"]);
export type PlanCode = z.infer<typeof PlanCodeSchema>;

export const SubscriptionStatusSchema = z.enum(["ACTIVE", "CANCELED", "PAST_DUE"]);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

export const PreviewStatusSchema = z.enum(["STARTING", "RUNNING", "FAILED", "STOPPED"]);
export type PreviewStatus = z.infer<typeof PreviewStatusSchema>;

export const ChatRoleSchema = z.enum(["USER", "ASSISTANT"]);
export type ChatRole = z.infer<typeof ChatRoleSchema>;

export const ChatMessageStatusSchema = z.enum(["STREAMING", "COMPLETE", "FAILED"]);
export type ChatMessageStatus = z.infer<typeof ChatMessageStatusSchema>;

export const ChatEventTypeSchema = z.enum(["THOUGHT", "MESSAGE", "TOOL_LOG", "FILE_EDIT"]);
export type ChatEventType = z.infer<typeof ChatEventTypeSchema>;

export const ChatEventStatusSchema = z.enum(["PENDING", "CONFIRMED", "FAILED"]);
export type ChatEventStatus = z.infer<typeof ChatEventStatusSchema>;

export const MessagePhaseSchema = z.enum(["start", "planning", "completed"]);
export type MessagePhase = z.infer<typeof MessagePhaseSchema>;

export const ErrorCodeSchema = z.enum([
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
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;
