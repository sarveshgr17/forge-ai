import type { Readable } from "node:stream";
import { DomainError, isPublishing, type PublishEvent } from "@forge/shared";
import type { FastifyInstance } from "fastify";
import { type EventWriter, openEventStream } from "../../lib/sse.ts";
import { PUBLISH_RATE_LIMIT } from "../../plugins/rate-limit.ts";

const PUBLISH = "/api/projects/:projectId/publish";

export function registerPublishRoutes(app: FastifyInstance): void {
  const { publications, signals, accounts } = app;
  const open = new Map<AbortController, Promise<void>>();
  app.addHook("preClose", async () => {
    for (const controller of open.keys()) controller.abort();
    await Promise.all(open.values());
  });

  app.get(PUBLISH, { config: { projectRole: "VIEWER" } }, (request) => publications.state(request.projectId));

  app.post(
    PUBLISH,
    { config: { projectRole: "OWNER", rateLimit: PUBLISH_RATE_LIMIT } },
    async ({ projectId, userId }, reply) => {
      await accounts.requireVerified(userId);
      reply.code(202);
      return publications.start({ projectId, userId });
    },
  );

  app.delete(PUBLISH, { config: { projectRole: "OWNER" } }, async (request, reply) => {
    await publications.stop(request.projectId);
    return reply.code(204).send();
  });

  async function follow(
    projectId: string,
    events: EventWriter<PublishEvent>,
    next: () => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    while (!signal.aborted) {
      const changed = next(); // before reading, so that no change is missed
      const data = await publications.state(projectId);
      await events.send({ event: "publish", data });
      if (!isPublishing(data)) return;
      await changed;
    }
  }

  async function openPublishStream(projectId: string, controller: AbortController): Promise<Readable> {
    const { signal } = controller;
    let change = Promise.withResolvers<undefined>();
    const wake = () => { change.resolve(undefined); };
    const next = async () => {
      change = Promise.withResolvers();
      if (!signal.aborted) await change.promise;
    };
    const stop = await signals.listen(publications.topicOf(projectId), wake).catch((cause: unknown) => {
      throw new DomainError("SERVICE_UNAVAILABLE", "Progress is unavailable. Try again.", { cause });
    });
    signal.addEventListener("abort", wake);
    const events = openEventStream<PublishEvent>(signal);
    const run = follow(projectId, events, next, signal)
      .catch((error: unknown) => { app.log.error({ err: error, projectId }, "A publish stream failed"); })
      .finally(() => {
        stop();
        events.end();
        open.delete(controller);
      });
    open.set(controller, run);
    return events.stream;
  }

  app.get(
    `${PUBLISH}/stream`,
    { config: { projectRole: "VIEWER", isStream: true }, exposeHeadRoute: false },
    async ({ projectId }, reply) => {
      const controller = new AbortController();
      reply.raw.once("close", () => { controller.abort(); });
      return reply
        .headers({
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          "x-accel-buffering": "no",
        })
        .send(await openPublishStream(projectId, controller));
    },
  );
}
