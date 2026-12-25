import { z } from "zod";
import { previewSlugSchema, sandboxStatusSchema } from "./deploy.ts";
import { fileEntrySchema, filePathSchema } from "./file.ts";

/** Everything that `apps/api` and `apps/runner` say to each other. */

// Jobs, from the API to the runner.

export const QUEUES = { deploy: "deploy", sync: "sync", reap: "reap" } as const;

/** Lets the runner continue the trace of the request that asked for a job. */
const traceSchema = z.record(z.string(), z.string()).optional();

/** Enough to remove a sandbox after its project, and so its session, is gone. */
export const sandboxJobSchema = z.object({ sessionId: z.uuid(), slug: previewSlugSchema });
export type SandboxJob = z.infer<typeof sandboxJobSchema>;

/** `endsBy` is when the sandbox ends however busy it is. */
export const deployJobSchema = sandboxJobSchema.extend({ endsBy: z.iso.datetime(), trace: traceSchema });
export type DeployJob = z.infer<typeof deployJobSchema>;

export const syncJobSchema = z.object({ sessionId: z.uuid(), trace: traceSchema });
export type SyncJob = z.infer<typeof syncJobSchema>;

// The internal API, which the runner calls.

export const SANDBOX_ERROR_CODES = [
  "QUEUE_UNAVAILABLE",
  "PROVISION_FAILED",
  "PROJECT_TOO_LARGE",
  "INSTALL_FAILED",
  "START_FAILED",
] as const;
export const sandboxErrorCodeSchema = z.enum(SANDBOX_ERROR_CODES);
export type SandboxErrorCode = z.infer<typeof sandboxErrorCodeSchema>;

export const reportStatusSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.enum(["PROVISIONING", "SYNCING", "INSTALLING", "READY"]),
    /** The provider's own name for the sandbox. */
    providerRef: z.string().min(1).max(255).optional(),
  }),
  z.object({ status: z.literal("FAILED"), errorCode: sandboxErrorCodeSchema }),
]);
export type ReportStatusInput = z.infer<typeof reportStatusSchema>;

/** Not accepted means that the session is over, or was READY already. `status` tells which. */
export const reportStatusResultSchema = z.object({
  accepted: z.boolean(),
  status: sandboxStatusSchema,
});
export type ReportStatusResult = z.infer<typeof reportStatusResultSchema>;

export const sandboxFileSchema = fileEntrySchema.extend({
  /** Reads this one blob, for a short time. */
  url: z.url(),
});
export type SandboxFile = z.infer<typeof sandboxFileSchema>;

/** What to write and delete to bring a sandbox to `snapshotId`. */
export const sandboxFilesSchema = z.object({
  snapshotId: z.uuid(),
  files: z.array(sandboxFileSchema),
  deleted: z.array(filePathSchema),
});
export type SandboxFiles = z.infer<typeof sandboxFilesSchema>;

export const reportSyncedSchema = z.object({ snapshotId: z.uuid() });

/** `over` also covers sessions that no longer exist. */
export const expireResultSchema = z.discriminatedUnion("over", [
  z.object({ over: z.literal(true) }),
  z.object({ over: z.literal(false), expiresAt: z.iso.datetime() }),
]);
export type ExpireResult = z.infer<typeof expireResultSchema>;

/** The runner sends the sandboxes that it has, and learns which ones should not exist. */
export const reconcileSchema = z.object({ sessionIds: z.array(z.uuid()) });
export const reconcileResultSchema = z.object({ over: z.array(z.uuid()) });

// Preview routes in Redis. The runner writes them and the preview proxy reads them.

export const previewRouteKey = (slug: string): string => `forge:preview:${slug}`;

export const previewRouteSchema = z.object({ sessionId: z.uuid(), target: z.url() });
export type PreviewRoute = z.infer<typeof previewRouteSchema>;
