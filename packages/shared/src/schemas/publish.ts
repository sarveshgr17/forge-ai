import { z } from "zod";

/** The part of a published app's address that is its own. */
export const siteNameSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);

/** What the build of an app may put in `dist`. */
export const MAX_SITE_FILES = 2000;
export const MAX_SITE_BYTES = 25 * 1024 * 1024;

export const publicationStatusSchema = z.enum(["QUEUED", "BUILDING", "READY", "FAILED"]);
export type PublicationStatus = z.infer<typeof publicationStatusSchema>;

export const publishStateSchema = z.object({
  /** What everybody can open now. */
  live: z
    .object({ url: z.url(), version: z.int().positive(), publishedAt: z.iso.datetime() })
    .nullable(),
  /** The last time that somebody published, which may not have worked, or not be over. */
  latest: z
    .object({
      status: publicationStatusSchema,
      version: z.int().positive(),
      /** Why it failed. */
      error: z.string().nullable(),
    })
    .nullable(),
});
export type PublishState = z.infer<typeof publishStateSchema>;

export const isPublishing = ({ latest }: PublishState): boolean =>
  latest?.status === "QUEUED" || latest?.status === "BUILDING";

/** Frames of the publish stream, which ends when nothing is under way. */
export const publishEventSchema = z.object({ event: z.literal("publish"), data: publishStateSchema });
export type PublishEvent = z.infer<typeof publishEventSchema>;
