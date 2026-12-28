import { z } from "zod";
import { errorDetailSchema } from "../errors.ts";
import { aiToolNameSchema } from "../schemas/chat.ts";
import { filePathSchema } from "../schemas/file.ts";
import { snapshotVersionSchema } from "../schemas/snapshot.ts";

/** Counts the calls to the model within a turn, from 1. */
const stepSchema = z.int().positive().optional();

/** Frames of the chat stream: `event` is the SSE event name, `data` its JSON payload. */
export const chatEventSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("message"), data: z.object({ delta: z.string() }) }),
  // A summary of what the model thinks. It is only shown, never saved.
  z.object({ event: z.literal("reasoning"), data: z.object({ delta: z.string(), step: stepSchema }) }),
  z.object({
    event: z.literal("tool"),
    data: z.object({
      toolCallId: z.string().min(1),
      name: aiToolNameSchema,
      status: z.enum(["started", "completed", "failed"]),
      step: stepSchema,
      // Not checked, because a call that failed can have asked for anything. For display only.
      paths: z.array(z.string()).optional(),
    }),
  }),
  // Whether the app builds, in a turn that thinks. `step` is the last one before the check.
  z.object({
    event: z.literal("check"),
    data: z.object({
      status: z.enum(["started", "passed", "failed", "skipped"]),
      step: z.int().positive(),
    }),
  }),
  // The model went silent, so the step starts over. What it had sent does not count: its tools,
  // files and thoughts, and the reply after `replyLength`.
  z.object({
    event: z.literal("retry"),
    data: z.object({ step: z.int().positive(), replyLength: z.int().nonnegative() }),
  }),
  // What the turn cost. Sent once, when it is over.
  z.object({
    event: z.literal("usage"),
    data: z.object({
      tokens: z.int().nonnegative(),
      /** The turn had to stop early, so it may be unfinished. What it did is saved. */
      wasCutShort: z.boolean().optional(),
      /** That was because the user has no tokens left for the day. */
      isOutOfTokens: z.boolean().optional(),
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
