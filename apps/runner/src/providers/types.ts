import type { SandboxErrorCode } from "@forge/shared";

export interface SandboxSpec {
  sessionId: string;
  slug: string;
}

export interface FileChanges {
  files: { path: string; content: Buffer }[];
  /** Deleted before `files` are written. */
  deleted: string[];
}

/** A failure that the user is told about, by its code. The message is for the logs. */
export class SandboxError extends Error {
  override readonly name = "SandboxError";
  readonly code: SandboxErrorCode;

  constructor(code: SandboxErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/**
 * Runs untrusted projects, each in a sandbox of its own that is named by its session. The
 * suite in test/provider-contract.ts says what every provider must do.
 *
 * A sandbox holds no credentials. It can reach the npm registry, but no private address and no
 * other sandbox.
 */
export interface SandboxProvider {
  /** An empty sandbox. When this rejects, `destroy` removes what there is of it. */
  create: (spec: SandboxSpec) => Promise<{
    /** The provider's own name for the sandbox. */
    ref: string;
    /** Where the preview proxy will find the app. Never reused for another sandbox. */
    target: string;
  }>;
  /** Changes files of the project, also while the app runs. */
  sync: (sessionId: string, changes: FileChanges) => Promise<void>;
  /** Rejects with INSTALL_FAILED. */
  install: (sessionId: string) => Promise<void>;
  /** Starts the dev server, without waiting for it. */
  start: (sessionId: string) => Promise<void>;
  /** Resolves when the app answers. Rejects with START_FAILED. */
  waitUntilReady: (sessionId: string) => Promise<void>;
  /** Safe to repeat, to run twice at once, and to call for a sandbox that never existed. */
  destroy: (sessionId: string) => Promise<void>;
  /** Every sandbox, including those that are only partly created or removed. */
  list: () => Promise<SandboxSpec[]>;
}
