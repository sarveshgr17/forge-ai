import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  checkFilesSchema,
  type CheckResult,
  type PublishResult,
  type ExpireResult,
  expireResultSchema,
  reconcileResultSchema,
  type ReportStatusInput,
  type ReportStatusResult,
  reportStatusResultSchema,
  type SandboxFile,
  type SandboxFiles,
  sandboxFilesSchema,
} from "@forge/shared";
import { carrierOf } from "@forge/telemetry";
import { type FileChanges, SandboxError, type SiteFile } from "./providers/types.ts";

/** Changes that bring a sandbox to a snapshot, with their contents. */
export interface Download {
  snapshotId: string;
  changes: FileChanges;
}

/** The internal API of apps/api, which is all that the runner knows about projects. */
export interface InternalApi {
  report: (sessionId: string, input: ReportStatusInput) => Promise<ReportStatusResult>;
  /** The files of the snapshot that was deployed. */
  files: (sessionId: string) => Promise<Download>;
  /** What has changed since the last `synced`. Undefined when the session is over. */
  changes: (sessionId: string) => Promise<Download | undefined>;
  synced: (sessionId: string, snapshotId: string) => Promise<void>;
  expire: (sessionId: string) => Promise<ExpireResult>;
  reconcile: (sessionIds: string[]) => Promise<string[]>;
  /** The files to build. Undefined when nobody waits for the check any more. */
  checkFiles: (checkId: string) => Promise<FileChanges | undefined>;
  reportCheck: (checkId: string, result: CheckResult) => Promise<void>;
  /** The files to publish. Undefined when that is over. */
  publicationFiles: (publicationId: string) => Promise<FileChanges | undefined>;
  addPublishedFiles: (publicationId: string, files: SiteFile[]) => Promise<void>;
  reportPublication: (publicationId: string, result: PublishResult) => Promise<void>;
}

const ATTEMPTS = 4;
const TIMEOUT_MS = 15_000;
const DOWNLOADS_AT_ONCE = 8;
const UPLOADS_AT_ONCE = 4;
/** All files are in memory at once. */
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

export function createInternalApi({
  url,
  token,
  retryDelayMs = 500,
}: {
  url: string;
  token: string;
  retryDelayMs?: number;
}): InternalApi {
  /** Tries again if the server is down or failing. Every call here can safely be repeated. */
  async function fetchWithRetry(target: string, init: RequestInit = {}): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      const isLast = attempt === ATTEMPTS;
      try {
        const signal = AbortSignal.timeout(TIMEOUT_MS);
        const response = await fetch(target, { ...init, signal, redirect: "error" });
        if (response.status < 500 || isLast) return response;
        await response.body?.cancel();
      } catch (error) {
        if (isLast) throw error;
      }
      await sleep(retryDelayMs * 2 ** (attempt - 1));
    }
  }

  /** Undefined when the answer is 404 or has no content. */
  async function call(method: "GET" | "POST", path: string, body?: object): Promise<unknown> {
    const response = await fetchWithRetry(`${url}/internal${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...carrierOf(),
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (response.status === 404 || response.status === 204) return undefined;
    if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}`);
    return response.json();
  }

  async function downloadFile({ path, sha256, url: source }: SandboxFile) {
    const response = await fetchWithRetry(source);
    // Without the URL, because it is a credential.
    if (!response.ok) throw new Error(`Storage answered ${String(response.status)} for ${path}`);
    const content = Buffer.from(await response.arrayBuffer());
    if (createHash("sha256").update(content).digest("hex") !== sha256) {
      throw new Error(`${path} does not match its hash`);
    }
    return { path, content };
  }

  async function downloadAll(files: SandboxFile[]): Promise<FileChanges["files"]> {
    const total = files.reduce((sum, file) => sum + file.sizeBytes, 0);
    if (total > MAX_TOTAL_BYTES) {
      throw new SandboxError("PROJECT_TOO_LARGE", `The project has ${String(total)} bytes`);
    }
    const contents: FileChanges["files"] = [];
    const queue = files.values(); // shared, so each file is taken once
    await Promise.all(
      Array.from({ length: DOWNLOADS_AT_ONCE }, async () => {
        for (const file of queue) contents.push(await downloadFile(file));
      }),
    );
    return contents;
  }

  const download = async ({ snapshotId, files, deleted }: SandboxFiles): Promise<Download> => ({
    snapshotId,
    changes: { files: await downloadAll(files), deleted },
  });

  return {
    report: async (sessionId, input) =>
      reportStatusResultSchema.parse(await call("POST", `/sandboxes/${sessionId}/status`, input)),
    files: async (sessionId) =>
      download(sandboxFilesSchema.parse(await call("GET", `/sandboxes/${sessionId}/files`))),
    async changes(sessionId) {
      const changes = await call("GET", `/sandboxes/${sessionId}/changes`);
      return changes === undefined ? undefined : download(sandboxFilesSchema.parse(changes));
    },
    async synced(sessionId, snapshotId) {
      await call("POST", `/sandboxes/${sessionId}/synced`, { snapshotId });
    },
    expire: async (sessionId) =>
      expireResultSchema.parse(await call("POST", `/sandboxes/${sessionId}/expire`)),
    reconcile: async (sessionIds) =>
      reconcileResultSchema.parse(await call("POST", "/sandboxes/reconcile", { sessionIds })).over,
    async checkFiles(checkId) {
      const found = await call("GET", `/checks/${checkId}/files`);
      if (found === undefined) return undefined;
      return { files: await downloadAll(checkFilesSchema.parse(found).files), deleted: [] };
    },
    async publicationFiles(publicationId) {
      const found = await call("GET", `/publications/${publicationId}/files`);
      if (found === undefined) return undefined;
      return { files: await downloadAll(checkFilesSchema.parse(found).files), deleted: [] };
    },
    async addPublishedFiles(publicationId, files) {
      const queue = files.values(); // shared, so each file is taken once
      await Promise.all(
        Array.from({ length: UPLOADS_AT_ONCE }, async () => {
          for (const { path, content } of queue) {
            const target = `${url}/internal/publications/${publicationId}/files?path=${encodeURIComponent(path)}`;
            const response = await fetchWithRetry(target, {
              method: "POST",
              headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream", ...carrierOf() },
              body: new Uint8Array(content),
            });
            await response.body?.cancel();
            if (!response.ok) throw new Error(`Sending ${path} answered ${String(response.status)}`);
          }
        }),
      );
    },
    async reportPublication(publicationId, result) {
      await call("POST", `/publications/${publicationId}/result`, result);
    },
    async reportCheck(checkId, result) {
      await call("POST", `/checks/${checkId}/result`, result);
    },
  };
}
