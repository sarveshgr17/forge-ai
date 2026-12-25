import { z } from "zod";

export const deployResponseSchema = z.object({ jobId: z.string().min(1).max(64) });
export type DeployResponse = z.infer<typeof deployResponseSchema>;

export const previewSlugSchema = z.string().regex(/^[a-z0-9]{24}$/);

export const sandboxStatusSchema = z.enum([
  "QUEUED",
  "PROVISIONING",
  "SYNCING",
  "INSTALLING",
  "READY",
  "FAILED",
  "STOPPED",
  "EXPIRED",
]);
export type SandboxStatus = z.infer<typeof sandboxStatusSchema>;
