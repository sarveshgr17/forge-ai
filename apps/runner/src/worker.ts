import { deployJobSchema, QUEUES, sandboxJobSchema, syncJobSchema } from "@forge/shared";
import { DelayedError, type Job, Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import { createDeployer, type Deps } from "./deploy.ts";
import { createReaper } from "./reaper.ts";
import { createReconciler } from "./reconcile.ts";
import { createSyncer } from "./sync.ts";

const RECONCILE = "reconcile";
const RECONCILE_EVERY_MS = 60_000;

export interface RunnerOptions extends Deps {
  /** Needs `maxRetriesPerRequest: null`. The caller closes it. */
  redis: Redis;
  queuePrefix: string;
  /** How many deploys run at once. */
  concurrency: number;
}

/** Starts working on jobs. `close` waits for the jobs in progress. */
export async function startRunner({
  redis,
  queuePrefix: prefix,
  concurrency,
  ...deps
}: RunnerOptions): Promise<{ close: () => Promise<void> }> {
  const { log } = deps;
  const deploy = createDeployer(deps);
  const sync = createSyncer(deps);
  const reap = createReaper(deps);
  const reconcile = createReconciler(deps);

  const reaps = new Queue(QUEUES.reap, { connection: redis, prefix });
  reaps.on("error", (error) => { log.error({ err: error }, "Queue error"); });

  const work = (name: string, atOnce: number, run: (job: Job, token?: string) => Promise<void>) => {
    const worker = new Worker(name, run, { connection: redis, prefix, concurrency: atOnce });
    worker.on("error", (error) => { log.error({ err: error, queue: name }, "Worker error"); });
    worker.on("failed", (job, error) => {
      const data = job?.data as unknown;
      log.error({ err: error, queue: name, jobId: job?.id, data }, "A job failed");
    });
    return worker;
  };

  const workers = [
    work(QUEUES.deploy, concurrency, (job) => deploy(deployJobSchema.parse(job.data))),
    work(QUEUES.sync, 5, (job) => sync(syncJobSchema.parse(job.data))),
    work(QUEUES.reap, 5, async (job, token) => {
      if (job.name === RECONCILE) {
        await reconcile();
        return;
      }
      const lookAgainAt = await reap(sandboxJobSchema.parse(job.data));
      if (!lookAgainAt) return;
      // The clocks may differ a little, so never at once.
      await job.moveToDelayed(Math.max(lookAgainAt.getTime(), Date.now() + 1000), token);
      throw new DelayedError(); // tells BullMQ that the job has been moved
    }),
  ];

  // One schedule for all runners. The extra job is for what a crash of this one left behind.
  const opts = { removeOnComplete: true, removeOnFail: { age: 3600 } };
  const template = { name: RECONCILE, data: {}, opts };
  await reaps.upsertJobScheduler(RECONCILE, { every: RECONCILE_EVERY_MS }, template);
  await reaps.add(RECONCILE, {}, opts);
  await Promise.all(workers.map((worker) => worker.waitUntilReady()));

  return {
    async close() {
      await Promise.all(workers.map((worker) => worker.close()));
      await reaps.close();
    },
  };
}
