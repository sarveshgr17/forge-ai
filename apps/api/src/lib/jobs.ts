import { type CheckJob, type DeployJob, type PublishJob, QUEUES, type SandboxJob, type SyncJob } from "@forge/shared";
import { carrierOf } from "@forge/telemetry";
import { Queue } from "bullmq";
import type { Redis } from "ioredis";

/** What the API asks of the runner. */
export interface Jobs {
  /** This and `sync` pass the current trace on to the runner. */
  deploy: (jobId: string, data: DeployJob) => Promise<void>;
  /** Removes the sandbox at `at`, unless activity has extended its time by then. */
  reapAt: (at: Date, data: SandboxJob) => Promise<void>;
  /** Removes a sandbox whose session is over. */
  remove: (data: SandboxJob) => Promise<void>;
  /** Brings a sandbox up to date with the project's head. */
  sync: (data: SyncJob) => Promise<void>;
  /** Builds an app that is not saved yet. */
  check: (data: CheckJob) => Promise<void>;
  /** Builds an app for the public. */
  publish: (data: PublishJob) => Promise<void>;
  close: () => Promise<void>;
}

const HOUR_S = 3600;

export function createJobs(redis: Redis, prefix: string, onError: (error: Error) => void): Jobs {
  const open = <Data>(name: string) => {
    const queue = new Queue<Data, void, string, Data, void, string>(name, {
      connection: redis,
      prefix,
      defaultJobOptions: {
        removeOnComplete: { age: HOUR_S },
        removeOnFail: { age: 24 * HOUR_S },
      },
    });
    queue.on("error", onError);
    return queue;
  };
  const deploys = open<DeployJob>(QUEUES.deploy);
  const syncs = open<SyncJob>(QUEUES.sync);
  const reaps = open<SandboxJob>(QUEUES.reap);
  const checks = open<CheckJob>(QUEUES.check);
  const publishes = open<PublishJob>(QUEUES.publish);
  const retry = { attempts: 5, backoff: { type: "exponential", delay: 2000 } };

  return {
    async deploy(jobId, data) {
      // One attempt: a deploy that failed has cleaned up after itself and ended its session.
      await deploys.add("deploy", { ...data, trace: carrierOf() }, { jobId });
    },
    async reapAt(at, data) {
      const delay = Math.max(0, at.getTime() - Date.now());
      await reaps.add("reap", data, { ...retry, jobId: `reap-${data.sessionId}`, delay });
    },
    async remove(data) {
      await reaps.add("reap", data, { ...retry, jobId: `remove-${data.sessionId}` });
    },
    async sync(data) {
      // At most one runs and one waits per sandbox, so an older state never lands last.
      const deduplication = { id: data.sessionId, keepLastIfActive: true };
      await syncs.add("sync", { ...data, trace: carrierOf() }, { ...retry, attempts: 3, deduplication });
    },
    async check(data) {
      // One attempt, because somebody is waiting for it.
      await checks.add("check", { ...data, trace: carrierOf() }, { jobId: data.checkId });
    },
    async publish(data) {
      await publishes.add("publish", { ...data, trace: carrierOf() }, { jobId: data.publicationId });
    },
    async close() {
      await Promise.all([publishes.close(), checks.close(), deploys.close(), syncs.close(), reaps.close()]);
    },
  };
}
