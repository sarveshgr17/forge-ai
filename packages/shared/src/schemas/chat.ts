import { z } from "zod";

export const chatRequestSchema = z.object({ message: z.string().min(1).max(8000) });
export type ChatRequest = z.infer<typeof chatRequestSchema>;

export const chatRoleSchema = z.enum(["USER", "ASSISTANT"]);
export type ChatRole = z.infer<typeof chatRoleSchema>;

export const turnStatusSchema = z.enum(["COMPLETED", "ABORTED", "FAILED"]);
export type TurnStatus = z.infer<typeof turnStatusSchema>;

export const chatMessageSchema = z.object({
  id: z.uuid(),
  turnId: z.uuid(),
  seq: z.int().positive(),
  role: chatRoleSchema,
  status: turnStatusSchema,
  content: z.string(),
  authorId: z.uuid().nullable(),
  snapshotId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;
