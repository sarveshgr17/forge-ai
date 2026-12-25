import { z } from "zod";
import { errorDetailSchema } from "../errors.ts";
import { filePathSchema } from "../schemas/file.ts";
import { snapshotVersionSchema } from "../schemas/snapshot.ts";

export const aiToolNameSchema = z.enum(["read_files", "write_file", "delete_file", "list_files"]);
export type AiToolName = z.infer<typeof aiToolNameSchema>;

/** Frames of the chat stream: `event` is the SSE event name, `data` its JSON payload. */
export const chatEventSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("message"), data: z.object({ delta: z.string() }) }),
  z.object({
    event: z.literal("tool"),
    data: z.object({
      toolCallId: z.string().min(1),
      name: aiToolNameSchema,
      status: z.enum(["started", "completed", "failed"]),
    }),
  }),
  z.object({
    event: z.literal("file"), // staged; permanent only once `snapshot` arrives
    data: z.discriminatedUnion("action", [
      z.object({ action: z.literal("write"), path: filePathSchema, content: z.string() }),
      z.object({ action: z.literal("delete"), path: filePathSchema }),
    ]),
  }),
  z.object({
    event: z.literal("snapshot"),
    data: z.object({ snapshotId: z.uuid(), version: snapshotVersionSchema }),
  }),
  z.object({ event: z.literal("error"), data: errorDetailSchema }),
]);
export type ChatEvent = z.infer<typeof chatEventSchema>;
