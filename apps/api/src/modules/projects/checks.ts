import { randomUUID } from "node:crypto";
import { type CheckFiles, checkResultSchema, type CheckResult, DomainError, type FileEntry } from "@forge/shared";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { Jobs } from "../../lib/jobs.ts";
import type { BlobStore } from "../../lib/s3.ts";
import type { Signals } from "../../lib/signals.ts";
import { createSlug, withUrls } from "./sandboxes.ts";

/**
 * Has the runner build files that are not committed yet. A check lives in Redis and only for
 * as long as somebody waits for it, so there is nothing to clean up after a crash.
 */
export interface Checks {
  /** Never rejects: what goes wrong on our side is `skipped`. The blobs must be stored. */
  run: (files: FileEntry[], signal: AbortSignal, timeoutMs: number) => Promise<CheckResult>;

  // For the runner. Both throw NOT_FOUND when the check is over.
  files: (checkId: string) => Promise<CheckFiles>;
  report: (checkId: string, result: CheckResult) => Promise<void>;
  /** Those of `ids` that are not checks under way. */
  without: (ids: string[]) => Promise<string[]>;
}

/** Longer than anybody waits. Only matters if the API dies. */
const TTL_MS = 5 * 60_000;

type Entry = { files: FileEntry[] } | { result: CheckResult };

const SKIPPED: CheckResult = { status: "skipped" };

export function createChecks(
  {
    redis,
    blobs,
    jobs,
    signals,
    log,
  }: { redis: Redis; blobs: BlobStore; jobs: Jobs; signals: Signals; log: FastifyBaseLogger },
  prefix: string,
): Checks {
  // Not `check:`, which is where BullMQ keeps the job with the same ID.
  const keyOf = (checkId: string) => `${prefix}:open-check:${checkId}`;

  async function read(checkId: string): Promise<Entry | undefined> {
    const value = await redis.get(keyOf(checkId));
    return value === null ? undefined : (JSON.parse(value) as Entry);
  }

  /** Waits until there is a result, or until `ended`. */
  async function follow(checkId: string, ended: AbortSignal, onChange: (wake: () => void) => void) {
    for (;;) {
      const { promise: changed, resolve } = Promise.withResolvers<undefined>();
      onChange(() => { resolve(undefined); }); // before reading, so that no change is missed
      const entry = await read(checkId);
      if (entry && "result" in entry) return entry.result;
      if (!entry || ended.aborted) return SKIPPED;
      await changed;
    }
  }

  return {
    async run(files, signal, timeoutMs) {
      if (timeoutMs <= 0) return SKIPPED;
      const checkId = randomUUID();
      const ended = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      let wake: () => void = () => undefined;
      const onEvent = () => { wake(); };
      ended.addEventListener("abort", onEvent);
      let stop: (() => void) | undefined;
      try {
        stop = await signals.listen(checkId, onEvent);
        await redis.set(keyOf(checkId), JSON.stringify({ files } satisfies Entry), "PX", TTL_MS);
        await jobs.check({ checkId, slug: createSlug() });
        return await follow(checkId, ended, (next) => { wake = next; });
      } catch (error) {
        log.error({ err: error, checkId }, "Could not check an app");
        return SKIPPED;
      } finally {
        stop?.();
        ended.removeEventListener("abort", onEvent);
        // The runner sees that it is gone, and removes the sandbox.
        await redis.del(keyOf(checkId)).catch(() => undefined);
      }
    },

    async files(checkId) {
      const entry = await read(checkId);
      if (!entry || !("files" in entry)) throw new DomainError("NOT_FOUND", "Check not found");
      return { files: await withUrls(blobs, entry.files) };
    },

    async report(checkId, input) {
      const result = checkResultSchema.parse(input);
      if (result.status === "failed") result.output = result.output.toWellFormed().replaceAll("\0", "");
      const value = JSON.stringify({ result } satisfies Entry);
      const isOpen = await redis.set(keyOf(checkId), value, "PX", TTL_MS, "XX");
      if (isOpen === null) throw new DomainError("NOT_FOUND", "Check not found");
      await signals.send(checkId);
    },

    async without(ids) {
      if (ids.length === 0) return [];
      const entries = await redis.mget(ids.map(keyOf));
      return ids.filter((_id, index) => entries[index] === null);
    },
  };
}
