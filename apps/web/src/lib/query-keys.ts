export const keys = {
  billing: ["billing"],
  preferences: ["preferences"],
  publish: (id: string) => ["publish", id],
  data: (id: string, environment: string) => ["data", id, environment],
  dataRecords: (id: string, environment: string, collection: string) => ["data", id, environment, "records", collection],
  dataUsers: (id: string, environment: string) => ["data", id, environment, "users"],
  projects: ["projects"],
  project: (id: string) => ["project", id],
  members: (id: string) => ["members", id],
  head: (id: string) => ["head", id],
  snapshots: (id: string) => ["snapshots", id],
  snapshot: (id: string, snapshotId: string) => ["snapshot", id, snapshotId],
  messages: (id: string) => ["messages", id],
  /** By hash, so content that was loaded once is never out of date. */
  content: (id: string, path: string, sha256: string) => ["content", id, path, sha256],
  /** `use` differs each time a preview is opened, because a ticket works only once. */
  previewTicket: (id: string, use: string) => ["preview-ticket", id, use],
} as const;
