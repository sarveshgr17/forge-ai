import { checkJobSchema, deployJobSchema, publishJobSchema, QUEUES, sandboxJobSchema, syncJobSchema } from "@forge/shared";
import { inSpan, SpanKind } from "@forge/telemetry";
import { DelayedError, type Job, Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import { createChecker } from "./check.ts";
import { createDeployer, type Deps } from "./deploy.ts";
import { createPublisher } from "./publish.ts";
import { createReaper } from "./reaper.ts";
import { createReconciler } from "./reconcile.ts";
import { createSyncer } from "./sync.ts";
import { createMetrics, measureProvider, type Metrics } from "./telemetry.ts";

const RECONCILE = "reconcile";
const RECONCILE_EVERY_MS = 60_000;
/** Apart from the deploys, so that neither has to wait for the other. */
const CHECKS_AT_ONCE = 2;
const PUBLISHES_AT_ONCE = 1;

export interface RunnerOptions extends Deps {
  /** Needs `maxRetriesPerRequest: null`. The caller closes it. */
  redis: Redis;
  queuePrefix: string;
  /** How many deploys run at once. */
  concurrency: number;
  metrics?: Metrics;
}

/** Continues the trace of the request that asked for a job. Reaping has none: nobody waits. */
const traced = (
  name: string,
  { trace }: { trace?: Record<string, string> | undefined },
  run: () => Promise<void>,
) => (trace ? inSpan(name, { kind: SpanKind.CONSUMER, parent: trace }, run) : run());

/** Starts working on jobs. `close` waits for the jobs in progress. */
export async function startRunner({
  redis,
  queuePrefix: prefix,
  concurrency,
  metrics = createMetrics(),
  ...others
}: RunnerOptions): Promise<{ close: () => Promise<void> }> {
  const { log } = others;
  const deps = { ...others, provider: measureProvider(others.provider, metrics) };
  const deploy = createDeployer(deps);
  const sync = createSyncer(deps);
  const reap = createReaper(deps);
  const check = createChecker(deps);
  const publish = createPublisher(deps);
  const reconcile = createReconciler(deps);

  const reaps = new Queue(QUEUES.reap, { connection: redis, prefix });
  reaps.on("error", (error) => { log.error({ err: error }, "Queue error"); });

  const work = (name: string, atOnce: number, run: (job: Job, token?: string) => Promise<void>) => {
    const worker = new Worker(name, run, { connection: redis, prefix, concurrency: atOnce });
    worker.on("error", (error) => { log.error({ err: error, queue: name }, "Worker error"); });
    worker.on("completed", () => { metrics.job(name, "completed"); });
    worker.on("failed", (job, error) => {
      metrics.job(name, "failed");
      const data = job?.data as unknown;
      log.error({ err: error, queue: name, jobId: job?.id, data }, "A job failed");
    });
    return worker;
  };

  const workers = [
    work(QUEUES.deploy, concurrency, (job) => {
      const data = deployJobSchema.parse(job.data);
      const jobId = job.id;
      if (!jobId) throw new Error("Missing deploy job ID");
      return traced("deploy job", data, () => deploy({ ...data, jobId }));
    }),
    work(QUEUES.sync, 5, (job) => {
      const data = syncJobSchema.parse(job.data);
      return traced("sync job", data, () => sync(data));
    }),
    work(QUEUES.check, CHECKS_AT_ONCE, (job) => {
      const data = checkJobSchema.parse(job.data);
      return traced("check job", data, () => check(data));
    }),
    work(QUEUES.publish, PUBLISHES_AT_ONCE, (job) => {
      const data = publishJobSchema.parse(job.data);
      return traced("publish job", data, () => publish(data));
    }),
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
