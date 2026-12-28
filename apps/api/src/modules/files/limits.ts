import { DomainError, type FileEntry } from "@forge/shared";

/** A project's size (D101). Far more than an app needs, and it keeps one from filling the storage. */
export const MAX_FILES = 2000;
export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_PROJECT_BYTES = 20 * 1024 * 1024;

const MB = 1024 * 1024;

/** The AI's changes and the user's meet this at their commit, and the AI's also when it writes. */
export function requireFits(files: readonly Pick<FileEntry, "path" | "sizeBytes">[]): void {
  const refuse = (message: string) => { throw new DomainError("LIMIT_REACHED", message); };
  if (files.length > MAX_FILES) refuse(`A project can have ${String(MAX_FILES)} files at most.`);
  const large = files.find(({ sizeBytes }) => sizeBytes > MAX_FILE_BYTES);
  if (large) refuse(`"${large.path}" is too large. A file can have ${String(MAX_FILE_BYTES / MB)} MB at most.`);
  if (files.reduce((sum, { sizeBytes }) => sum + sizeBytes, 0) > MAX_PROJECT_BYTES) {
    refuse(`A project can have ${String(MAX_PROJECT_BYTES / MB)} MB at most.`);
  }
}
