import { z } from "zod";
import { fileEntrySchema } from "./file.ts";

export const snapshotSourceSchema = z.enum(["SEED", "AI", "MANUAL", "RESTORE"]);
export type SnapshotSource = z.infer<typeof snapshotSourceSchema>;

export const snapshotVersionSchema = z.int().positive();

export const snapshotSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  version: snapshotVersionSchema,
  source: snapshotSourceSchema,
  parentId: z.uuid().nullable(),
  restoredFromId: z.uuid().nullable(),
  authorId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const snapshotDetailSchema = snapshotSchema.extend({ files: z.array(fileEntrySchema) });
export type SnapshotDetail = z.infer<typeof snapshotDetailSchema>;

/** `baseSnapshotId` is the current head; the snapshot to restore is in the URL. */
export const restoreSnapshotSchema = z.object({ baseSnapshotId: z.uuid() });
export type RestoreSnapshotInput = z.infer<typeof restoreSnapshotSchema>;

/** Query of the snapshot list, newest first. `before` is the last version already seen. */
export const listSnapshotsSchema = z.object({
  before: z.coerce.number().pipe(snapshotVersionSchema).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListSnapshotsInput = z.infer<typeof listSnapshotsSchema>;
