import { z } from "zod";
import { previewSlugSchema, sandboxStatusSchema } from "./deploy.ts";
import { fileEntrySchema, filePathSchema } from "./file.ts";

/** Everything that `apps/api` and `apps/runner` say to each other. */

// Jobs, from the API to the runner.

export const QUEUES = { deploy: "deploy", sync: "sync", reap: "reap", check: "check", publish: "publish" } as const;

/** Lets the runner continue the trace of the request that asked for a job. */
const traceSchema = z.record(z.string(), z.string()).optional();

/** Enough to remove a sandbox after its project, and so its session, is gone. */
export const sandboxJobSchema = z.object({ sessionId: z.uuid(), slug: previewSlugSchema });
export type SandboxJob = z.infer<typeof sandboxJobSchema>;

/**
 * `endsBy` is when the sandbox ends however busy it is. With `reuse`, there should be one already,
 * to be brought up to date.
 */
export const deployJobSchema = sandboxJobSchema.extend({
  endsBy: z.iso.datetime(),
  reuse: z.boolean().optional(),
  trace: traceSchema,
});
export type DeployJob = z.infer<typeof deployJobSchema>;

export const syncJobSchema = z.object({ sessionId: z.uuid(), trace: traceSchema });
export type SyncJob = z.infer<typeof syncJobSchema>;

/** Builds an app whose files are not committed yet. Its sandbox is named by `checkId`. */
export const checkJobSchema = z.object({ checkId: z.uuid(), slug: previewSlugSchema, trace: traceSchema });
export type CheckJob = z.infer<typeof checkJobSchema>;

/** Builds an app for the public. Its sandbox is named by `publicationId`. */
export const publishJobSchema = z.object({ publicationId: z.uuid(), slug: previewSlugSchema, trace: traceSchema });
export type PublishJob = z.infer<typeof publishJobSchema>;

// The internal API, which the runner calls.

/** The end of what a failed command of an app printed. More would only cost the model tokens. */
export const MAX_APP_OUTPUT = 4000;

export const SANDBOX_ERROR_CODES = [
  "QUEUE_UNAVAILABLE",
  "PROVISION_FAILED",
  "PROJECT_TOO_LARGE",
  "INSTALL_FAILED",
  "NETWORK_FAILED",
  "START_FAILED",
] as const;
export const sandboxErrorCodeSchema = z.enum(SANDBOX_ERROR_CODES);
export type SandboxErrorCode = z.infer<typeof sandboxErrorCodeSchema>;

export const reportStatusSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.enum(["PROVISIONING", "SYNCING", "INSTALLING", "READY"]),
    /** A delayed READY must still belong to this deploy, even on a reused session. */
    jobId: z.string().min(1).max(64).optional(),
    /** The provider's own name for the sandbox. */
    providerRef: z.string().min(1).max(255).optional(),
  }),
  z.object({
    status: z.literal("FAILED"),
    errorCode: sandboxErrorCodeSchema,
    /** The end of what the app's own command printed. None if the failure is ours. */
    output: z.string().max(MAX_APP_OUTPUT).optional(),
  }),
]);
export type ReportStatusInput = z.infer<typeof reportStatusSchema>;

/** Not accepted means that the session is over, was READY already, or has a newer job. `status` tells which. */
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

export const checkFilesSchema = z.object({ files: z.array(sandboxFileSchema) });
export type CheckFiles = z.infer<typeof checkFilesSchema>;

/** Skipped means that we could not check, which says nothing about the app. */
export const checkResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("passed") }),
  z.object({ status: z.literal("failed"), output: z.string().max(MAX_APP_OUTPUT) }),
  z.object({ status: z.literal("skipped") }),
]);
export type CheckResult = z.infer<typeof checkResultSchema>;

/** `built` comes after every file has been sent. `skipped` means that we could not build it. */
export const publishResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("built") }),
  z.object({ status: z.literal("failed"), output: z.string().max(MAX_APP_OUTPUT) }),
  z.object({ status: z.literal("skipped") }),
]);
export type PublishResult = z.infer<typeof publishResultSchema>;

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
