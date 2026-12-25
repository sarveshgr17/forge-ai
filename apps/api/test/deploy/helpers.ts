import { randomUUID } from "node:crypto";
import {
  deployEventSchema,
  deployResponseSchema,
  QUEUES,
  type ReportStatusInput,
  type SandboxStatus,
} from "@forge/shared";
import { type Job, Queue } from "bullmq";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { Redis } from "ioredis";
import { onTestFinished } from "vitest";
import { buildApp } from "../../src/app.ts";
import { buildInternalServer } from "../../src/internal/server.ts";
import {
  type Actor,
  createActor,
  createProject,
  INTERNAL_TOKEN,
  type Method,
  testConfig,
} from "../helpers.ts";

const ENDED: SandboxStatus[] = ["FAILED", "STOPPED", "EXPIRED"];

/** Writes a session directly, for tests that do not start with a deploy. */
export async function createSession(
  app: FastifyInstance,
  session: {
    projectId: string;
    userId: string;
    status: SandboxStatus;
    expiresAt?: Date;
    createdAt?: Date;
  },
) {
  const { headSnapshotId } = await app.prisma.project.findUniqueOrThrow({
    where: { id: session.projectId },
  });
  if (headSnapshotId === null) throw new Error("The project has no head");
  return app.prisma.sandboxSession.create({
    data: {
      expiresAt: new Date(Date.now() + 60_000),
      ...session,
      snapshotId: headSnapshotId,
      provider: "DOCKER",
      slug: randomUUID().replaceAll("-", "").slice(0, 24),
      jobId: randomUUID(),
      endedAt: ENDED.includes(session.status) ? new Date() : null,
    },
  });
}

/** The API with its internal listener, and what the tests need to look at behind it. */
export async function startDeployApi(config = testConfig) {
  const app = await buildApp(config);
  onTestFinished(() => app.close());
  const internal = await buildInternalServer(app, config);
  await app.ready();

  const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  const queues = Object.values(QUEUES).map(
    (name) => new Queue(name, { connection, prefix: config.queuePrefix }),
  );
  onTestFinished(async () => {
    await Promise.all(queues.map((queue) => queue.close()));
    connection.disconnect();
  });

  /** A call by the runner. */
  const call = (method: Method, url: string, body?: object): Promise<LightMyRequestResponse> =>
    internal.inject({
      method,
      url: `/internal/sandboxes${url}`,
      headers: { authorization: `Bearer ${INTERNAL_TOKEN}` },
      ...(body === undefined ? {} : { payload: body }),
    });

  return {
    app,
    internal,
    call,
    report: (sessionId: string, input: ReportStatusInput) =>
      call("POST", `/${sessionId}/status`, input),

    /** The jobs that were added for a session. */
    jobsOf: async (sessionId: string): Promise<Job[]> => {
      const jobs = await Promise.all(
        queues.map((queue) => queue.getJobs(["waiting", "delayed", "prioritized"])),
      );
      return jobs.flat().filter((job) => (job.data as { sessionId: string }).sessionId === sessionId);
    },

    session: (id: string) => app.prisma.sandboxSession.findUniqueOrThrow({ where: { id } }),

    /** Deploys, and returns the new session. */
    deploy: async (actor: Actor, projectId: string) => {
      const response = await actor.send("POST", `/api/projects/${projectId}/deploy`);
      if (response.statusCode !== 202) throw new Error(`Not deployed: ${response.body}`);
      const { jobId } = deployResponseSchema.parse(response.json());
      return app.prisma.sandboxSession.findUniqueOrThrow({ where: { jobId } });
    },
  };
}

export type DeployApi = Awaited<ReturnType<typeof startDeployApi>>;

export async function startWithProject(config = testConfig) {
  const api = await startDeployApi(config);
  const ada = await createActor(api.app);
  const project = await createProject(ada);
  return { ...api, ada, project };
}

export function eventsIn(body: string) {
  return body.split("\n\n").flatMap((frame) => {
    const match = /^event: (.*)\ndata: (.*)$/.exec(frame);
    if (!match) return [];
    return [deployEventSchema.parse({ event: match[1], data: JSON.parse(match[2] ?? "") as unknown })];
  });
}
