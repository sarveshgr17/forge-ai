import { stripVTControlCharacters } from "node:util";
import { MAX_APP_OUTPUT, type SandboxErrorCode } from "@forge/shared";

export interface SandboxSpec {
  sessionId: string;
  slug: string;
}

export interface FileChanges {
  files: { path: string; content: Buffer }[];
  /** Deleted before `files` are written. */
  deleted: string[];
}

/** A file that the build of an app made. */
export interface SiteFile {
  path: string;
  content: Buffer;
}

/** The end of what an app printed, without colours. */
export const printable = (output: string): string =>
  stripVTControlCharacters(output).slice(-MAX_APP_OUTPUT).toWellFormed();

/** A failure that the user is told about, by its code. The message is for the logs. */
export class SandboxError extends Error {
  override readonly name = "SandboxError";
  readonly code: SandboxErrorCode;
  /** What the app's own command printed before it failed. None if the failure is ours. */
  readonly output: string | undefined;

  constructor(
    code: SandboxErrorCode,
    message: string,
    { output, ...options }: ErrorOptions & { output?: string } = {},
  ) {
    super(message, options);
    this.code = code;
    this.output = output;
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
  /** Rejects with INSTALL_FAILED, or with NETWORK_FAILED if the app is not the reason. */
  install: (sessionId: string) => Promise<void>;
  /**
   * Runs the app's own build. Resolves to the end of its output if it failed, and to undefined
   * if it did not. Rejects if it could not run to its end, which says nothing about the app.
   */
  build: (sessionId: string) => Promise<string | undefined>;
  /** What the build has put in `dist`. Rejects if that is more than an app may publish. */
  readSite: (sessionId: string) => Promise<SiteFile[]>;
  /** Starts the dev server, without waiting for it. */
  start: (sessionId: string) => Promise<void>;
  /** Ends the dev server, so that it can be started again. Does nothing if there is none. */
  stop: (sessionId: string) => Promise<void>;
  /** Resolves when the app answers. Rejects with START_FAILED. */
  waitUntilReady: (sessionId: string) => Promise<void>;
  /** Safe to repeat, to run twice at once, and to call for a sandbox that never existed. */
  destroy: (sessionId: string) => Promise<void>;
  /** Every sandbox, including those that are only partly created or removed. */
  list: () => Promise<SandboxSpec[]>;
}
