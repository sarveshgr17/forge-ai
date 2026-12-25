import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { aiToolNameSchema, type ChatEvent, DomainError, type Snapshot } from "@forge/shared";
import { inSpan, type Span } from "@forge/telemetry";
import { isStepCount, type ModelMessage, streamText } from "ai";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { Prisma } from "../../generated/prisma/client.ts";
import type { PrismaClient } from "../../lib/prisma.ts";
import type { BlobStore } from "../../lib/s3.ts";
import { type EventWriter, openEventStream } from "../../lib/sse.ts";
import type { Metrics } from "../../telemetry.ts";
import { extendReservation, quotaExceeded, reserveTokens, settleTokens, type TokenUsage } from "../billing/quota.ts";
import { lockProject } from "../projects/lock.ts";
import { commitSnapshot } from "../snapshots/commit.ts";
import { getHead } from "../snapshots/service.ts";
import { type Changeset, createChangeset } from "./changeset.ts";
import { buildHistory, loadTurns, type ToolCallRecord } from "./context.ts";
import { acquireGenerationLock, type GenerationLock } from "./lock.ts";
import { createMeter, MAX_OUTPUT_TOKENS, type Meter } from "./meter.ts";
import type { ChatModel } from "./model.ts";
import { buildInstructions } from "./prompt.ts";
import { createTools } from "./tools.ts";

const MAX_STEPS = 10;
/** What counts as the model's first token. */
const FIRST_PARTS = new Set(["text-delta", "reasoning-delta", "tool-input-start", "tool-input-delta", "tool-call"]);
/** Shorter than a reservation lives. */
const TURN_TIMEOUT_MS = 10 * 60_000;

interface Stores {
  prisma: PrismaClient;
  redis: Redis;
  blobs: BlobStore;
  metrics: Metrics;
}

interface TurnRequest {
  projectId: string;
  userId: string;
  message: string;
  model: ChatModel;
  /** Aborted when the client goes away. A DomainError as the reason means a failure of ours. */
  controller: AbortController;
  log: FastifyBaseLogger;
}

interface Turn extends TurnRequest {
  turnId: string;
  startedAt: number;
  baseSnapshotId: string;
  instructions: string;
  messages: ModelMessage[];
  changeset: Changeset;
  meter: Meter;
  lock: GenerationLock;
  events: EventWriter<ChatEvent>;
  /** The reply so far. */
  reply: string;
  toolCalls: ToolCallRecord[];
}

/** Thrown inside a turn when the client is gone. */
class ClientGone extends Error {}

/** Removes the two things that a Postgres text cannot hold. */
const storable = (text: string) => text.toWellFormed().replaceAll("\0", "");

const providerFailed = (message: string, cause?: unknown) =>
  new DomainError("AI_PROVIDER_FAILED", message, { cause });

/** Paths for the record. A call that failed can have had any input at all. */
function pathsOf(input: unknown): string[] {
  const { data } = z
    .union([
      z.object({ path: z.string() }).transform(({ path }) => [path]),
      z.object({ paths: z.array(z.string()) }).transform(({ paths }) => paths),
    ])
    .safeParse(input);
  return (data ?? []).slice(0, 20).map((path) => storable(path.slice(0, 512)));
}

export interface ChatService {
  /** Starts a turn and returns its event stream, or throws before anything was sent. */
  start: (request: TurnRequest) => Promise<Readable>;
  /** Ends open turns, and waits until they are saved and settled. */
  close: () => Promise<void>;
}

export function createChatService({ prisma, redis, blobs, metrics }: Stores): ChatService {
  const active = new Map<AbortController, Promise<void>>();
  let isClosing = false;
  const stop = (controller: AbortController) => {
    controller.abort(new DomainError("SERVICE_UNAVAILABLE", "The server is restarting. Try again."));
  };

  /** Everything that can refuse a turn, while the answer can still be a plain HTTP error. */
  async function prepare(
    request: TurnRequest,
    lock: GenerationLock,
    startedAt: number,
  ): Promise<Turn> {
    const { projectId, userId, message, model, controller } = request;
    // Waits for an edit that was being committed when the lock was taken. Later ones see the
    // lock and are refused, so the head read next stays the head until this turn is over.
    await prisma.$transaction((tx) => lockProject(tx, projectId));
    const [head, turns] = await Promise.all([
      getHead(prisma, projectId),
      loadTurns(prisma, projectId),
    ]);
    const instructions = buildInstructions(head.files);
    const messages: ModelMessage[] = [...buildHistory(turns), { role: "user", content: message }];
    const meter = createMeter(instructions + JSON.stringify(messages));
    const turnId = randomUUID();
    const tokens = meter.tokensWithNextStep();
    await reserveTokens(prisma, { userId, projectId, turnId, model: model.modelId, tokens });
    return {
      ...request,
      turnId,
      startedAt,
      baseSnapshotId: head.id,
      instructions,
      messages,
      changeset: createChangeset(head.files, blobs),
      meter,
      lock,
      events: openEventStream(controller.signal),
      reply: "",
      toolCalls: [],
    };
  }

  /** Runs the model to the end of the turn. Throws if it does not get there. */
  async function generate(turn: Turn, span: Span): Promise<void> {
    const { meter, events, userId, turnId, log } = turn;
    const { signal } = turn.controller;
    const quota = { isExhausted: false };
    let hasStarted = false;
    const result = streamText({
      model: turn.model,
      instructions: turn.instructions,
      messages: turn.messages,
      tools: createTools(turn.changeset),
      toolCallConcurrency: 1, // so that changes to one file apply in the order they were made
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      abortSignal: signal,
      stopWhen: [
        isStepCount(MAX_STEPS),
        // Asked only when the model wants to go on.
        async ({ steps }) => {
          if (steps.length >= MAX_STEPS) return true;
          const tokens = meter.tokensWithNextStep();
          quota.isExhausted = !(await extendReservation(prisma, { userId, turnId, tokens }));
          return quota.isExhausted;
        },
      ],
      // The meter listens here and not to the stream below, which can lag behind the next step.
      prepareStep: () => {
        meter.startStep();
        return {};
      },
      onChunk: ({ chunk }) => {
        meter.onPart(chunk);
        if (hasStarted || !FIRST_PARTS.has(chunk.type)) return;
        hasStarted = true;
        metrics.firstToken(turn.model.modelId, (performance.now() - turn.startedAt) / 1000);
        span.addEvent("first token");
      },
      onStepEnd: (step) => { meter.endStep(step); },
      onError: () => undefined, // handled below
    });

    const started = new Set<string>();
    const reportStart = async (toolCallId: string, toolName: string) => {
      const { data: name } = aiToolNameSchema.safeParse(toolName);
      if (!name || started.has(toolCallId)) return;
      started.add(toolCallId);
      await events.send({ event: "tool", data: { toolCallId, name, status: "started" } });
    };
    const reportEnd = async (
      { toolCallId, toolName, input }: { toolCallId: string; toolName: string; input: unknown },
      status: "completed" | "failed",
    ) => {
      const { data: name } = aiToolNameSchema.safeParse(toolName);
      if (!name) return;
      turn.toolCalls.push({ name, paths: pathsOf(input), status });
      await events.send({ event: "tool", data: { toolCallId, name, status } });
    };

    let separator = "";
    for await (const part of result.stream) {
      switch (part.type) {
        case "text-start":
          if (turn.reply !== "") separator = "\n\n";
          break;
        case "text-delta": {
          const delta = separator + storable(part.text);
          if (delta === separator) break;
          separator = "";
          turn.reply += delta;
          await events.send({ event: "message", data: { delta } });
          break;
        }
        case "tool-input-start":
          await reportStart(part.id, part.toolName);
          break;
        case "tool-call":
          await reportStart(part.toolCallId, part.toolName);
          break;
        case "tool-result":
          if (!part.dynamic && part.toolName === "write_file") {
            const { path, content } = part.input;
            await events.send({ event: "file", data: { action: "write", path, content } });
          } else if (!part.dynamic && part.toolName === "delete_file") {
            await events.send({ event: "file", data: { action: "delete", path: part.input.path } });
          }
          await reportEnd(part, "completed");
          break;
        case "tool-error":
          log.info({ err: part.error, tool: part.toolName }, "An AI tool call failed");
          await reportEnd(part, "failed");
          break;
        case "error":
          throw providerFailed("The AI provider failed. Try again.", part.error);
        case "finish":
          if (quota.isExhausted) throw quotaExceeded();
          // Anything else means that the last step was cut off.
          if (part.finishReason === "stop" || part.finishReason === "tool-calls") return;
          throw providerFailed(
            part.finishReason === "content-filter"
              ? "The AI provider blocked this reply. Try to rephrase your message."
              : "The AI's reply was cut off. Try a smaller request.",
          );
      }
    }
    throw providerFailed("The AI provider ended its reply early. Try again.");
  }

  /** Both messages of the turn, numbered after the last. Needs the project's lock. */
  async function saveMessages(
    tx: Prisma.TransactionClient,
    { projectId, turnId, userId, message, reply, toolCalls }: Turn,
    status: "COMPLETED" | "ABORTED" | "FAILED",
    snapshotId: string | null,
  ): Promise<void> {
    const { _max } = await tx.chatMessage.aggregate({ where: { projectId }, _max: { seq: true } });
    const seq = (_max.seq ?? 0) + 1;
    const shared = { projectId, turnId, status };
    await tx.chatMessage.createMany({
      data: [
        { ...shared, seq, role: "USER", content: message, authorId: userId },
        { ...shared, seq: seq + 1, role: "ASSISTANT", content: reply, toolCalls, snapshotId },
      ],
    });
  }

  /** Commits the files, the messages and the charge together, or none of them. */
  async function complete(turn: Turn): Promise<Snapshot | null> {
    const { projectId, userId, turnId, baseSnapshotId } = turn;
    const files = await turn.changeset.store();
    return prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      let snapshot: Snapshot | null = null;
      if (files) {
        // A turn can take minutes, so the caller may have lost the right to edit since.
        const member = await tx.projectMember.findUnique({
          where: { projectId_userId: { projectId, userId } },
        });
        if (!member || member.role === "VIEWER") {
          throw new DomainError("FORBIDDEN", "You can no longer edit this project");
        }
        const change = { projectId, baseSnapshotId, source: "AI", authorId: userId, files } as const;
        snapshot = await commitSnapshot(tx, change);
      }
      await saveMessages(tx, turn, "COMPLETED", snapshot?.id ?? null);
      await settleTokens(tx, turnId, { usage: turn.meter.total(false), outcome: "COMPLETED" });
      return snapshot;
    });
  }

  /** Keeps the messages and the charge of a turn whose files are discarded. */
  async function giveUp(turn: Turn, outcome: "ABORTED" | "FAILED", wasCut: boolean): Promise<void> {
    const { projectId, turnId, log } = turn;
    const charge = { usage: turn.meter.total(wasCut), outcome };
    try {
      await prisma.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        await saveMessages(tx, turn, outcome, null);
        await settleTokens(tx, turnId, charge);
      });
    } catch (error) {
      // For example, the project was deleted. The tokens were used all the same.
      log.warn({ err: error, turnId }, "Could not save the messages of an unfinished turn");
      await settleTokens(prisma, turnId, charge);
    }
  }

  function record(
    { model: { modelId } }: Turn,
    span: Span,
    outcome: "completed" | "aborted" | "failed",
    usage: TokenUsage,
  ): void {
    metrics.turn(modelId, outcome, usage);
    span.setAttributes({
      "forge.outcome": outcome,
      "gen_ai.usage.input_tokens": usage.promptTokens,
      "gen_ai.usage.output_tokens": usage.completionTokens + usage.thinkingTokens,
    });
  }

  async function run(turn: Turn, span: Span): Promise<void> {
    const { controller, events, lock, log, turnId } = turn;
    const { signal } = controller;
    let last: ChatEvent | undefined;
    let wasCut = false;
    try {
      const timer = setTimeout(() => {
        controller.abort(providerFailed("The AI took too long. Try a smaller request."));
      }, TURN_TIMEOUT_MS);
      try {
        await generate(turn, span);
      } catch (error) {
        if (!signal.aborted) throw error;
        wasCut = true;
        throw signal.reason instanceof DomainError ? signal.reason : new ClientGone();
      } finally {
        clearTimeout(timer);
      }
      const snapshot = await complete(turn);
      record(turn, span, "completed", turn.meter.total(false));
      if (snapshot) {
        const { id: snapshotId, version } = snapshot;
        last = { event: "snapshot", data: { snapshotId, version } };
      }
    } catch (error) {
      const isAbort = error instanceof ClientGone;
      if (!isAbort) {
        log.error({ err: error, turnId }, "An AI turn failed");
        const { code, message } =
          error instanceof DomainError ? error : new DomainError("INTERNAL", "Something went wrong");
        last = { event: "error", data: { code, message } };
      }
      await giveUp(turn, isAbort ? "ABORTED" : "FAILED", wasCut).then(
        () => { record(turn, span, isAbort ? "aborted" : "failed", turn.meter.total(wasCut)); },
        (cause: unknown) => {
          log.error({ err: cause, turnId }, "Could not settle an AI turn; the sweep will");
        },
      );
    }
    // First, so that a client that reacts to the last event finds the project free.
    await lock.release();
    if (last) await events.send(last);
    events.end();
  }

  return {
    async start(request) {
      const startedAt = performance.now();
      const { controller, projectId } = request;
      const lock = await acquireGenerationLock(redis, projectId, () => {
        controller.abort(new DomainError("INTERNAL", "The project's lock was lost. Try again."));
      });
      let turn: Turn;
      try {
        turn = await prepare(request, lock, startedAt);
      } catch (error) {
        await lock.release();
        throw error;
      }
      if (isClosing) stop(controller);
      const attributes = { "gen_ai.request.model": turn.model.modelId };
      const running = inSpan("ai turn", { attributes }, (span) => run(turn, span));
      active.set(controller, running.finally(() => active.delete(controller)));
      return turn.events.stream;
    },

    async close() {
      isClosing = true;
      for (const controller of active.keys()) stop(controller);
      await Promise.all(active.values());
    },
  };
}
