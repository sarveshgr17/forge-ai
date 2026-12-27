import { z } from "zod";
import { errorDetailSchema } from "../errors.ts";
import { previewSlugSchema } from "../schemas/deploy.ts";

/** Frames of the deploy stream. `ready` and `failed` end it. */
export const deployEventSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("queued"), data: z.object({}) }),
  z.object({ event: z.literal("provisioning"), data: z.object({}) }),
  z.object({ event: z.literal("syncing"), data: z.object({}) }),
  z.object({ event: z.literal("installing"), data: z.object({}) }),
  z.object({ event: z.literal("ready"), data: z.object({ slug: previewSlugSchema }) }),
  z.object({
    event: z.literal("failed"),
    data: errorDetailSchema.extend({
      /** The end of what the app printed, if the app is what failed. Untrusted text. */
      output: z.string().optional(),
    }),
  }),
]);
export type DeployEvent = z.infer<typeof deployEventSchema>;
