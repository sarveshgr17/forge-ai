import { chatRequestSchema, DomainError, listMessagesSchema } from "@forge/shared";
import type { FastifyInstance } from "fastify";
import { CHAT_RATE_LIMIT } from "../../plugins/rate-limit.ts";
import { listMessages } from "./messages.ts";
import type { ChatModel } from "./model.ts";
import { type ChatLimits, createChatService } from "./service.ts";

export function registerChatRoutes(app: FastifyInstance, model: ChatModel | undefined, limits: ChatLimits): void {
  const chat = createChatService(app, limits);
  // Before the server waits for open connections, because a turn holds one.
  app.addHook("preClose", () => chat.close());

  app.get("/api/projects/:projectId/messages", { config: { projectRole: "VIEWER" } }, (request) =>
    listMessages(app.prisma, request.projectId, listMessagesSchema.parse(request.query)),
  );

  app.post(
    "/api/projects/:projectId/chat/stream",
    { config: { projectRole: "EDITOR", rateLimit: CHAT_RATE_LIMIT, isStream: true } },
    async (request, reply) => {
      const { message, think = false } = chatRequestSchema.parse(request.body);
      await app.accounts.requireVerified(request.userId);
      if (!model) throw new DomainError("SERVICE_UNAVAILABLE", "AI chat is not set up on this server");

      const controller = new AbortController();
      reply.raw.once("close", () => {
        if (!reply.raw.writableFinished) controller.abort(); // the client is gone
      });
      const { projectId, userId, log } = request;
      const stream = await chat.start({ projectId, userId, message, think, model, controller, log });
      return reply
        .headers({
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          "x-accel-buffering": "no",
        })
        .send(stream);
    },
  );
}
