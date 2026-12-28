import { z } from "zod";
import { snapshotVersionSchema } from "./snapshot.ts";

export const chatRequestSchema = z.object({
  message: z
    .string()
    .min(1)
    .max(8000)
    // Postgres stores neither, so the message could not be saved with the reply.
    .refine((text) => text.isWellFormed() && !text.includes("\0"), "Message must be valid text"),
  /** Think harder, and build the app before it is saved. Costs more tokens. */
  think: z.boolean().optional(),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

export const chatRoleSchema = z.enum(["USER", "ASSISTANT"]);
export type ChatRole = z.infer<typeof chatRoleSchema>;

export const turnStatusSchema = z.enum(["COMPLETED", "ABORTED", "FAILED"]);
export type TurnStatus = z.infer<typeof turnStatusSchema>;

export const aiToolNameSchema = z.enum(["read_files", "write_file", "edit_file", "delete_file", "list_files", "enable_backend"]);
export type AiToolName = z.infer<typeof aiToolNameSchema>;

/** How often the model may be called within a turn. */
export const MAX_TURN_STEPS = 10;
/** The same for a turn that thinks, fixes included. */
export const MAX_THINK_STEPS = 20;

/** Whether a turn used tools in its last step. One that finished ends with a reply instead. */
export const ranOutOfSteps = (
  toolCalls: readonly { step?: number | undefined }[],
  isThink = false,
): boolean => toolCalls.some(({ step = 0 }) => step >= (isThink ? MAX_THINK_STEPS : MAX_TURN_STEPS));

/** What the AI did in a turn. The paths are for display only, as in the `tool` event. */
export const chatToolCallSchema = z.object({
  name: aiToolNameSchema,
  paths: z.array(z.string()),
  status: z.enum(["completed", "failed"]),
  step: z.int().positive().optional(),
});
export type ChatToolCall = z.infer<typeof chatToolCallSchema>;

/** Whether the app could be built after `step`. It is skipped if no runner answered in time. */
export const chatCheckSchema = z.object({
  status: z.enum(["passed", "failed", "skipped"]),
  step: z.int().positive(),
});
export type ChatCheck = z.infer<typeof chatCheckSchema>;

export const chatMessageSchema = z.object({
  id: z.uuid(),
  turnId: z.uuid(),
  seq: z.int().positive(),
  role: chatRoleSchema,
  status: turnStatusSchema,
  content: z.string(),
  authorId: z.uuid().nullable(),
  snapshotId: z.uuid().nullable(),
  /** Of the snapshot above. */
  snapshotVersion: snapshotVersionSchema.nullable().optional(),
  /** Of the assistant only. */
  toolCalls: z.array(chatToolCallSchema).optional(),
  /** These five are of the whole turn, and also with the assistant only. */
  isThink: z.boolean().optional(),
  tokens: z.int().nonnegative().optional(),
  checks: z.array(chatCheckSchema).optional(),
  /** It had to stop early. For the step limit see `ranOutOfSteps`. */
  wasCutShort: z.boolean().optional(),
  /** That was because its author had no tokens left for the day. */
  isOutOfTokens: z.boolean().optional(),
  createdAt: z.iso.datetime(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

/** Query of the message list, newest first. `before` is the last `seq` already seen. */
export const listMessagesSchema = z.object({
  before: z.coerce.number().pipe(z.int().positive()).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListMessagesInput = z.infer<typeof listMessagesSchema>;
