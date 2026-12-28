import { z } from "zod";

/**
 * A relative, already-normalised POSIX path inside a project.
 *
 * Unsafe input is rejected, never cleaned up. Percent-encoded bytes are rejected
 * outright, so no later decoding step can turn a safe path into an unsafe one.
 */
export const filePathSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((path) => path.isWellFormed(), "Path must be valid Unicode")
  .refine((path) => !/\p{Cc}/u.test(path), "Path must not contain control characters")
  .refine((path) => !path.includes("\\"), "Path must use forward slashes")
  .refine((path) => !/%[0-9a-f]{2}/i.test(path), "Path must not be percent-encoded")
  .refine((path) => !/^(\/|[a-z]:)/i.test(path), "Path must be relative")
  .refine(
    (path) => path.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
    'Path must not contain empty, "." or ".." segments',
  );

export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

export const fileEntrySchema = z.object({
  path: filePathSchema,
  sha256: sha256Schema,
  sizeBytes: z.int().nonnegative(),
});
export type FileEntry = z.infer<typeof fileEntrySchema>;

/** `baseSnapshotId` is the head the edit was made against; a stale one gets a 409. */
export const saveFileSchema = z.object({
  path: filePathSchema,
  // Encoding a lone surrogate as UTF-8 would silently replace it.
  content: z.string().refine((text) => text.isWellFormed(), "Content must be valid Unicode"),
  baseSnapshotId: z.uuid(),
});
export type SaveFileInput = z.infer<typeof saveFileSchema>;

export const deleteFileSchema = z.object({ path: filePathSchema, baseSnapshotId: z.uuid() });
export type DeleteFileInput = z.infer<typeof deleteFileSchema>;

/** `path` becomes `newPath`, which must be free. */
export const moveFileSchema = deleteFileSchema.extend({ newPath: filePathSchema });
export type MoveFileInput = z.infer<typeof moveFileSchema>;

/** Query of a file read. Without `snapshotId` it reads the head. */
export const readFileSchema = z.object({ path: filePathSchema, snapshotId: z.uuid().optional() });
export type ReadFileInput = z.infer<typeof readFileSchema>;

export const fileContentSchema = fileEntrySchema.extend({
  snapshotId: z.uuid(),
  content: z.string(),
});
export type FileContent = z.infer<typeof fileContentSchema>;
