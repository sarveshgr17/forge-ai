import type { Readable } from "node:stream";
import {
  type DeployEvent,
  type DeployResponse,
  DomainError,
  type SandboxErrorCode,
  sandboxErrorCodeSchema,
} from "@forge/shared";
import type { FastifyInstance } from "fastify";
import type { SandboxSession } from "../../generated/prisma/client.ts";
import { type EventWriter, openEventStream } from "../../lib/sse.ts";

const DEPLOY = "/api/projects/:projectId/deploy";

const STEPS = ["QUEUED", "PROVISIONING", "SYNCING", "INSTALLING", "READY"] as const;

const FAILURES: Readonly<Record<SandboxErrorCode, string>> = {
  QUEUE_UNAVAILABLE: "Previews are unavailable. Try again.",
  PROVISION_FAILED: "The preview could not be created. Try again.",
  PROJECT_TOO_LARGE: "The project is too large for a preview.",
  INSTALL_FAILED: "npm install failed. Check the dependencies in package.json.",
  NETWORK_FAILED: "The app's packages could not be downloaded, because the connection to npm was lost or too slow. Your app is not the reason. Try again.",
  START_FAILED: 'The app did not start. Check that "npm run dev" works.',
};

function whyItEnded(session: SandboxSession | null): string {
  if (session?.status === "EXPIRED") return "This preview has expired.";
  if (session?.status !== "FAILED") return "This preview was stopped.";
  const code = sandboxErrorCodeSchema.safeParse(session.errorCode);
  return code.success ? FAILURES[code.data] : "The deploy failed. Try again.";
}

const failed = (message: string, output?: string): DeployEvent => ({
  event: "failed",
  data: { code: "DEPLOY_FAILED", message, ...(output !== undefined && { output }) },
});

function stepEvent(status: (typeof STEPS)[number], slug: string): DeployEvent {
  switch (status) {
    case "QUEUED": return { event: "queued", data: {} };
    case "PROVISIONING": return { event: "provisioning", data: {} };
    case "SYNCING": return { event: "syncing", data: {} };
    case "INSTALLING": return { event: "installing", data: {} };
    case "READY": return { event: "ready", data: { slug } };
  }
}

export function registerDeployRoutes(app: FastifyInstance): void {
  const { prisma, sandboxes, signals } = app;
  const open = new Map<AbortController, Promise<void>>();
  let isClosing = false;
  // Before the server waits for open connections, because a stream holds one.
  app.addHook("preClose", async () => {
    isClosing = true;
    for (const controller of open.keys()) controller.abort();
    await Promise.all(open.values());
  });

  app.post(DEPLOY, { config: { projectRole: "EDITOR" } }, async (request, reply) => {
    const { projectId, userId } = request;
    await app.accounts.requireVerified(userId);
    const { jobId } = await sandboxes.deploy({ projectId, userId });
    reply.code(202);
    return { jobId } satisfies DeployResponse;
  });

  /** Also cancels a deploy that is not ready yet. */
  app.delete(DEPLOY, { config: { projectRole: "EDITOR" } }, async (request, reply) => {
    await sandboxes.stop(request.projectId);
    return reply.code(204).send();
  });

  /** Sends every step up to the current one, then each new one until the deploy is over. */
  async function follow(
    { id }: SandboxSession,
    events: EventWriter<DeployEvent>,
    changes: { next: () => Promise<void> },
    signal: AbortSignal,
  ): Promise<void> {
    let sent = 0;
    while (!signal.aborted) {
      const changed = changes.next(); // before reading, so that no change is missed
      const session = await prisma.sandboxSession.findUnique({ where: { id } });
      const step = STEPS.findIndex((status) => status === session?.status);
      if (!session || step === -1) {
        const output = session?.status === "FAILED" ? await sandboxes.outputOf(id) : undefined;
        await events.send(failed(whyItEnded(session), output));
        return;
      }
      for (const status of STEPS.slice(sent, step + 1)) {
        await events.send(stepEvent(status, session.slug));
      }
      sent = Math.max(sent, step + 1); // a job that starts over goes back
      if (session.status === "READY") return;
      await changed;
    }
  }

  async function openDeployStream(
    session: SandboxSession,
    controller: AbortController,
  ): Promise<Readable> {
    const { signal } = controller;
    let change = Promise.withResolvers<undefined>();
    const wake = () => { change.resolve(undefined); };
    const next = async () => {
      change = Promise.withResolvers();
      if (!signal.aborted) await change.promise;
    };
    const stop = await signals.listen(session.id, wake).catch((cause: unknown) => {
      throw new DomainError("SERVICE_UNAVAILABLE", "Deploy progress is unavailable. Try again.", { cause });
    });
    signal.addEventListener("abort", wake);
    if (isClosing) controller.abort();
    const events = openEventStream<DeployEvent>(signal);
    const run = follow(session, events, { next }, signal)
      .catch((error: unknown) => {
        // No event: the deploy itself may be fine, and the client can connect again.
        app.log.error({ err: error, sessionId: session.id }, "A deploy stream failed");
      })
      .finally(() => {
        stop();
        events.end();
        open.delete(controller);
      });
    open.set(controller, run);
    return events.stream;
  }

  app.get<{ Params: { jobId: string } }>(
    `${DEPLOY}/:jobId/stream`,
    { config: { projectRole: "VIEWER", isStream: true }, exposeHeadRoute: false },
    async (request, reply) => {
      const { projectId } = request;
      const session = await prisma.sandboxSession.findFirst({
        where: { projectId, jobId: request.params.jobId },
      });
      if (!session) throw new DomainError("NOT_FOUND", "Deploy not found");

      const controller = new AbortController();
      reply.raw.once("close", () => { controller.abort(); });
      return reply
        .headers({
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          "x-accel-buffering": "no",
        })
        .send(await openDeployStream(session, controller));
    },
  );
}
