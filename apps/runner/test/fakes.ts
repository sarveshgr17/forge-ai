import { randomUUID } from "node:crypto";
import type { CheckResult, PublishResult, ReportStatusInput, SandboxStatus } from "@forge/shared";
import { Redis } from "ioredis";
import { pino } from "pino";
import { onTestFinished } from "vitest";
import type { InternalApi } from "../src/api.ts";
import type { FileChanges, SandboxProvider, SandboxSpec, SiteFile } from "../src/providers/types.ts";
import { createRoutes } from "../src/routes.ts";
import { newSpec } from "./provider-contract.ts";

export const silent = pino({ level: "silent" });

const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

export function openRedis(): Redis {
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
  onTestFinished(() => { redis.disconnect(); });
  return redis;
}

/** Queues that no other runner or test sees. They are deleted with the test. */
export function newQueuePrefix(): string {
  const prefix = `forge-test:${randomUUID()}`;
  onTestFinished(async () => {
    const redis = new Redis(redisUrl);
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(keys);
    redis.disconnect();
  });
  return prefix;
}

interface FakeSession {
  status: SandboxStatus;
  over: boolean;
  expiresAt: number;
  errorCode?: string;
  output?: string | undefined;
  synced?: string;
}

/** The API's side of a session, in memory. apps/api tests the real one. */
export function createFakeApi() {
  const sessions = new Map<string, FakeSession>();
  const checks = new Set<string>();
  const checkResults: CheckResult[] = [];
  const publications = new Set<string>();
  const published: SiteFile[] = [];
  const publishResults: PublishResult[] = [];
  const calls: string[] = [];
  const pending: { snapshotId: string; changes: FileChanges }[] = [];
  const end = (session: FakeSession, status: SandboxStatus) => {
    session.status = status;
    session.over = true;
  };

  const api: InternalApi = {
    report(sessionId, input: ReportStatusInput) {
      calls.push(input.status);
      const session = sessions.get(sessionId);
      if (!session || session.over || (session.status === "READY" && input.status !== "FAILED")) {
        return Promise.resolve({ accepted: false, status: session?.status ?? "STOPPED" });
      }
      session.status = input.status;
      if (input.status === "FAILED") {
        session.errorCode = input.errorCode;
        session.output = input.output;
        session.over = true;
      }
      return Promise.resolve({ accepted: true, status: input.status });
    },
    files() {
      const file = { path: "package.json", content: Buffer.from("{}") };
      return Promise.resolve({ snapshotId: "v1", changes: { files: [file], deleted: [] } });
    },
    changes(sessionId) {
      if (sessions.get(sessionId)?.over !== false) return Promise.resolve(undefined);
      const empty = { snapshotId: "head", changes: { files: [], deleted: [] } };
      return Promise.resolve(pending.shift() ?? empty);
    },
    synced(sessionId, snapshotId) {
      const session = sessions.get(sessionId);
      if (session) session.synced = snapshotId;
      return Promise.resolve();
    },
    expire(sessionId) {
      const session = sessions.get(sessionId);
      if (!session || session.over) return Promise.resolve({ over: true });
      if (session.expiresAt > Date.now()) {
        return Promise.resolve({ over: false, expiresAt: new Date(session.expiresAt).toISOString() });
      }
      end(session, "EXPIRED");
      return Promise.resolve({ over: true });
    },
    reconcile: (sessionIds) =>
      Promise.resolve(sessionIds.filter((id) => sessions.get(id)?.over !== false)),
    checkFiles(checkId) {
      const file = { path: "package.json", content: Buffer.from("{}") };
      return Promise.resolve(checks.has(checkId) ? { files: [file], deleted: [] } : undefined);
    },
    reportCheck(_checkId, result) {
      checkResults.push(result);
      return Promise.resolve();
    },
    publicationFiles(publicationId) {
      const file = { path: "package.json", content: Buffer.from("{}") };
      return Promise.resolve(publications.has(publicationId) ? { files: [file], deleted: [] } : undefined);
    },
    addPublishedFiles(_publicationId, files) {
      published.push(...files);
      return Promise.resolve();
    },
    reportPublication(_publicationId, result) {
      publishResults.push(result);
      return Promise.resolve();
    },
  };

  return {
    api,
    calls,
    pending,
    checks,
    checkResults,
    published,
    publishResults,
    addPublication(): SandboxSpec {
      const spec = newSpec();
      publications.add(spec.sessionId);
      return spec;
    },
    addCheck(): SandboxSpec {
      const spec = newSpec();
      checks.add(spec.sessionId);
      return spec;
    },
    stop(sessionId: string) {
      const session = sessions.get(sessionId);
      if (session) end(session, "STOPPED");
    },
    sessionOf(sessionId: string): FakeSession {
      const session = sessions.get(sessionId);
      if (!session) throw new Error("No such session");
      return session;
    },
    addSession(status: SandboxStatus = "QUEUED", ttlMs = 60_000): SandboxSpec {
      const spec = newSpec();
      sessions.set(spec.sessionId, { status, over: false, expiresAt: Date.now() + ttlMs });
      return spec;
    },
  };
}

/** Remembers what exists. `failAt` makes one step reject. */
export function createFakeProvider() {
  const existing = new Map<string, SandboxSpec>();
  const calls: string[] = [];
  const failures = new Map<string, Error>();
  const hooks = new Map<string, () => void>();
  const step = (name: string) => {
    calls.push(name);
    hooks.get(name)?.();
    const error = failures.get(name);
    return error ? Promise.reject(error) : Promise.resolve();
  };
  const provider: SandboxProvider = {
    async create(spec) {
      existing.set(spec.sessionId, spec); // like a real one, it may fail halfway
      await step("create");
      return { ref: "ref", target: `http://${spec.sessionId}:5173` };
    },
    sync: () => step("sync"),
    install: () => step("install"),
    async build() {
      await step("build");
      return fake.buildOutput;
    },
    async readSite() {
      await step("readSite");
      return [{ path: "index.html", content: Buffer.from("<html>") }];
    },
    start: () => step("start"),
    stop: () => step("stop"),
    waitUntilReady: () => step("waitUntilReady"),
    async destroy(sessionId) {
      await step("destroy");
      existing.delete(sessionId);
    },
    list: () => Promise.resolve([...existing.values()]),
  };
  const fake = {
    provider,
    calls,
    existing,
    /** Set it to make the build fail. */
    buildOutput: undefined as string | undefined,
    failAt: (name: string, error: Error = new Error(`${name} failed`)) => { failures.set(name, error); },
    /** Runs `hook` in the middle of a step. */
    onStep: (name: string, hook: () => void) => { hooks.set(name, hook); },
    recover: () => { failures.clear(); },
  };
  return fake;
}

export function createWorld() {
  const redis = openRedis();
  const fakeApi = createFakeApi();
  const fakeProvider = createFakeProvider();
  const routes = createRoutes(redis);
  const deps = { api: fakeApi.api, provider: fakeProvider.provider, routes, log: silent };
  return { redis, fakeApi, fakeProvider, routes, deps };
}
