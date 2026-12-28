import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import {
  aiToolNameSchema,
  type ChatEvent,
  type CheckResult,
  DomainError,
  type FileEntry,
  MAX_THINK_STEPS,
  MAX_TURN_STEPS,
  type Snapshot,
} from "@forge/shared";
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
import type { Checks } from "../projects/checks.ts";
import { lockProject } from "../projects/lock.ts";
import type { Sandboxes } from "../projects/sandboxes.ts";
import { commitSnapshot } from "../snapshots/commit.ts";
import { getHead } from "../snapshots/service.ts";
import { type Changeset, createChangeset } from "./changeset.ts";
import { buildHistory, type CheckRecord, loadTurns, type ToolCallRecord, type TurnRecord } from "./context.ts";
import { acquireGenerationLock, type GenerationLock } from "./lock.ts";
import { createMeter, MAX_OUTPUT_TOKENS, type Meter } from "./meter.ts";
import { type ChatModel, PROVIDER_OPTIONS } from "./model.ts";
import { buildInstructions, fixRequest } from "./prompt.ts";
import { createTools, type WrittenFile } from "./tools.ts";

/** What counts as the model's first token. */
const FIRST_PARTS = new Set(["text-delta", "reasoning-delta", "tool-input-start", "tool-input-delta", "tool-call"]);
/** Shorter than a reservation lives. */
const TURN_TIMEOUT_MS = 10 * 60_000;
/** What a check leaves of that for saving the turn. */
const SAVE_MS = 30_000;

/** How often a turn that thinks may try to repair a build. */
const MAX_FIXES = 2;
/** No fix starts after this, and none goes on after the other, so that the work is not lost. */
const LAST_FIX_MS = 6 * 60_000;
const END_FIX_MS = 8 * 60_000;

/** How often a step may start over because the model went silent. */
const MAX_RETRIES = 2;

export interface ChatLimits {
  checkTimeoutMs: number;
  /** For how long the model may send nothing. Longer on each try, and if it thinks. */
  aiSilenceMs: number;
}

interface Stores {
  prisma: PrismaClient;
  redis: Redis;
  blobs: BlobStore;
  checks: Checks;
  metrics: Metrics;
  sandboxes: Pick<Sandboxes, "push">;
}

interface TurnRequest {
  projectId: string;
  userId: string;
  message: string;
  /** Think harder, and have the app built before it is saved. */
  think: boolean;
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
  checks: CheckRecord[];
  /** Steps so far, fixes included. */
  steps: number;
  hasStarted: boolean;
  wasCutShort: boolean;
  /** Why it was cut short. The user has none left for the day. */
  isOutOfTokens: boolean;
}

/** Thrown inside a turn when the client is gone. */
class ClientGone extends Error {}

const elapsed = ({ startedAt }: Turn) => performance.now() - startedAt;
const maxSteps = ({ think }: Turn) => (think ? MAX_THINK_STEPS : MAX_TURN_STEPS);
const sum = ({ promptTokens, completionTokens, thinkingTokens }: TokenUsage) =>
  promptTokens + completionTokens + thinkingTokens;
const treeOf = (files: FileEntry[]) => JSON.stringify(files.map(({ path, sha256 }) => [path, sha256]).sort());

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

export function createChatService(
  { prisma, redis, blobs, checks, metrics, sandboxes }: Stores,
  { checkTimeoutMs, aiSilenceMs }: ChatLimits,
): ChatService {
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
    const { projectId, userId, message, think, model, controller } = request;
    // Waits for an edit that was being committed when the lock was taken. Later ones see the
    // lock and are refused, so the head read next stays the head until this turn is over.
    await prisma.$transaction((tx) => lockProject(tx, projectId));
    const [head, turns] = await Promise.all([
      getHead(prisma, projectId),
      loadTurns(prisma, projectId),
    ]);
    const instructions = buildInstructions(head.files, think);
    const messages: ModelMessage[] = [...buildHistory(turns), { role: "user", content: message }];
    const meter = createMeter(instructions + JSON.stringify(messages));
    const turnId = randomUUID();
    const tokens = meter.tokensWithNextStep();
    await reserveTokens(prisma, { userId, projectId, turnId, model: model.modelId, tokens, isThink: think });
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
      checks: [],
      steps: 0,
      hasStarted: false,
      wasCutShort: false,
      isOutOfTokens: false,
    };
  }

  /**
   * Whether the turn may take one more step. Reserves the tokens for it. If not, the turn is cut
   * short, which keeps what its finished steps did (D111).
   */
  async function mayGoOn(turn: Turn, isFix = false): Promise<boolean> {
    const { userId, turnId } = turn;
    if (!isFix || elapsed(turn) <= END_FIX_MS) {
      const tokens = turn.meter.tokensWithNextStep();
      if (await extendReservation(prisma, { userId, turnId, tokens })) return true;
      turn.isOutOfTokens = true;
    }
    turn.wasCutShort = true;
    return false;
  }

  /** Runs the model until the turn is done, and then builds and repairs the app if it thinks. */
  async function work(turn: Turn, span: Span): Promise<void> {
    await generate(turn, span, false);
    if (!turn.think) return;
    let checked: string | undefined;
    for (let fixes = 0; ; fixes++) {
      const files = await turn.changeset.store();
      if (!files || treeOf(files) === checked) return;
      checked = treeOf(files);
      const result = await check(turn, files);
      if (result.status !== "failed" || fixes === MAX_FIXES) return;
      if (turn.steps >= MAX_THINK_STEPS || elapsed(turn) > LAST_FIX_MS) return;
      const content = fixRequest(result.output);
      turn.meter.addPrompt(content);
      if (!(await mayGoOn(turn))) return; // the work is saved as it is
      turn.messages.push({ role: "user", content });
      await generate(turn, span, true);
    }
  }

  async function check(turn: Turn, files: FileEntry[]): Promise<CheckResult> {
    const { events, steps: step } = turn;
    const { signal } = turn.controller;
    await events.send({ event: "check", data: { status: "started", step } });
    const timeoutMs = Math.min(checkTimeoutMs, TURN_TIMEOUT_MS - SAVE_MS - elapsed(turn));
    const result = await checks.run(files, signal, timeoutMs);
    signal.throwIfAborted();
    const output = result.status === "failed" ? { output: result.output } : {};
    turn.checks.push({ check: result.status, step, ...output });
    await events.send({ event: "check", data: { status: result.status, step } });
    return result;
  }

  /** Runs the model until it has nothing left to do. Throws if it does not get there. */
  async function generate(turn: Turn, span: Span, isFix: boolean): Promise<void> {
    for (let tries = 1; ; tries++) {
      const stepsBefore = turn.steps;
      const silenceMs = aiSilenceMs * (tries + (turn.think ? 1 : 0));
      if ((await runSteps(turn, span, isFix, silenceMs)) === "done") return;

      const { steps, turnId, log, events, reply } = turn;
      if (steps > stepsBefore) tries = 1; // it got further than the last time
      log.warn({ turnId, step: steps + 1, tries, silenceMs }, "The AI model went silent");
      span.addEvent("model went silent");
      if (tries > MAX_RETRIES) {
        if (!isFix) throw providerFailed("The AI stopped answering. Try again in a moment.");
        turn.wasCutShort = true; // what the finished steps did is saved
        return;
      }
      if (!(await mayGoOn(turn, isFix))) {
        if (steps === 0) throw quotaExceeded(); // there is nothing to save
        return;
      }
      await events.send({ event: "retry", data: { step: steps + 1, replyLength: reply.length } });
    }
  }

  /** `silent` means that the model stopped sending. The step it was in has then been undone. */
  async function runSteps(turn: Turn, span: Span, isFix: boolean, silenceMs: number): Promise<"done" | "silent"> {
    const { meter, events, log } = turn;
    const { signal } = turn.controller;
    const stepsBefore = turn.steps;
    const finished: ModelMessage[] = [];
    let undoFiles: () => void = () => undefined;
    const written = new Map<string, WrittenFile[]>();
    const result = streamText({
      model: turn.model,
      providerOptions: PROVIDER_OPTIONS,
      // Always said, because the default differs by model, and the least shows no thoughts (D110).
      reasoning: turn.think ? "high" : "medium",
      instructions: turn.instructions,
      messages: turn.messages,
      tools: createTools(turn.changeset, written),
      toolCallConcurrency: 1, // so that changes to one file apply in the order they were made
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      abortSignal: signal,
      timeout: { firstChunkMs: silenceMs, chunkMs: silenceMs },
      stopWhen: [
        isStepCount(maxSteps(turn) - stepsBefore),
        // Asked only when the model wants to go on.
        async ({ steps }) => stepsBefore + steps.length >= maxSteps(turn) || !(await mayGoOn(turn, isFix)),
      ],
      // The meter listens here and not to the stream below, which can lag behind the next step.
      prepareStep: () => {
        meter.startStep();
        undoFiles = turn.changeset.mark();
        return {};
      },
      onChunk: ({ chunk }) => {
        meter.onPart(chunk);
        if (turn.hasStarted || !FIRST_PARTS.has(chunk.type)) return;
        turn.hasStarted = true;
        metrics.firstToken(turn.model.modelId, elapsed(turn) / 1000);
        span.addEvent("first token");
      },
      onStepEnd: (step) => {
        meter.endStep(step);
        finished.push(...step.response.messages);
      },
      onError: () => undefined, // handled below
    });

    let step = stepsBefore;
    let isDone = false;
    /** What the turn had when its last step finished. A step that sends nothing never starts. */
    let before = { steps: step, reply: turn.reply, toolCalls: turn.toolCalls.length };
    /** Without paths while the model is still writing the arguments, and then again with them. */
    const reportStart = async (toolCallId: string, toolName: string, paths?: string[]) => {
      const { data: name } = aiToolNameSchema.safeParse(toolName);
      if (!name) return;
      const data = { toolCallId, name, status: "started" as const, step, ...(paths && { paths }) };
      await events.send({ event: "tool", data });
    };
    const reportEnd = async (
      { toolCallId, toolName }: { toolCallId: string; toolName: string },
      status: "completed" | "failed",
      paths: string[],
    ) => {
      const { data: name } = aiToolNameSchema.safeParse(toolName);
      if (!name) return;
      turn.toolCalls.push({ name, paths, status, step });
      await events.send({ event: "tool", data: { toolCallId, name, status, step, paths } });
    };

    let separator = "";
    /** Blank text at the start of what the model thinks waits here, as there may be nothing else. */
    let blank = "";
    let hasThought = false;
    for await (const part of result.stream) {
      switch (part.type) {
        case "start-step":
          turn.steps = ++step;
          blank = "";
          hasThought = false;
          break;
        case "reasoning-start":
          if (hasThought) blank = "\n\n";
          break;
        case "reasoning-delta": {
          const delta = blank + storable(part.text);
          if (delta.trim() === "") {
            blank = delta;
            break;
          }
          await events.send({ event: "reasoning", data: { delta: hasThought ? delta : delta.trimStart(), step } });
          blank = "";
          hasThought = true;
          break;
        }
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
          await reportStart(part.toolCallId, part.toolName, pathsOf(part.input));
          break;
        case "tool-result": {
          let paths = pathsOf(part.input);
          if (!part.dynamic && part.toolName === "write_file") {
            const { path, content } = part.input;
            await events.send({ event: "file", data: { action: "write", path, content } });
          } else if (!part.dynamic && (part.toolName === "edit_file" || part.toolName === "enable_backend")) {
            const files = written.get(part.toolCallId) ?? [];
            written.delete(part.toolCallId);
            paths = files.map(({ path }) => path);
            for (const file of files) await events.send({ event: "file", data: { action: "write", ...file } });
          } else if (!part.dynamic && part.toolName === "delete_file") {
            await events.send({ event: "file", data: { action: "delete", path: part.input.path } });
          } else if (!part.dynamic && part.toolName === "read_files") {
            paths = pathsOf({ paths: part.output.files.flatMap((file) => ("content" in file ? [file.path] : [])) });
          }
          await reportEnd(part, "completed", paths);
          break;
        }
        case "tool-error":
          log.info({ err: part.error, tool: part.toolName }, "An AI tool call failed");
          await reportEnd(part, "failed", pathsOf(part.input));
          break;
        case "finish-step":
          before = { steps: step, reply: turn.reply, toolCalls: turn.toolCalls.length };
          break;
        case "abort":
          if (signal.aborted) break;
          undoFiles();
          meter.cutStep();
          turn.reply = before.reply;
          turn.toolCalls.length = before.toolCalls;
          turn.steps = before.steps;
          turn.messages.push(...finished);
          return "silent";
        case "error":
          throw providerFailed("The AI provider failed. Try again.", part.error);
        case "finish":
          // Anything else means that the last step was cut off.
          if (part.finishReason === "stop" || part.finishReason === "tool-calls") {
            isDone = true;
            break;
          }
          throw providerFailed(
            part.finishReason === "content-filter"
              ? "The AI provider blocked this reply. Try to rephrase your message."
              : "The AI's reply was cut off. Try a smaller request.",
          );
      }
    }
    if (!isDone) throw providerFailed("The AI provider ended its reply early. Try again.");
    turn.messages.push(...finished);
    return "done";
  }

  /** Both messages of the turn, numbered after the last. Needs the project's lock. */
  async function saveMessages(
    tx: Prisma.TransactionClient,
    { projectId, turnId, userId, message, reply, ...turn }: Turn,
    status: "COMPLETED" | "ABORTED" | "FAILED",
    snapshotId: string | null,
  ): Promise<void> {
    const { _max } = await tx.chatMessage.aggregate({ where: { projectId }, _max: { seq: true } });
    const seq = (_max.seq ?? 0) + 1;
    const shared = { projectId, turnId, status };
    const cutShort = turn.wasCutShort ? [{ wasCutShort: true as const, isOutOfTokens: turn.isOutOfTokens }] : [];
    const toolCalls: TurnRecord[] = [...turn.toolCalls, ...turn.checks, ...cutShort];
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
    const { controller, events, lock, log, projectId, turnId } = turn;
    const { signal } = controller;
    let last: ChatEvent | undefined;
    let used: TokenUsage | undefined;
    let wasCut = false;
    try {
      const timer = setTimeout(() => {
        controller.abort(providerFailed("The AI took too long. Try a smaller request."));
      }, TURN_TIMEOUT_MS);
      try {
        await work(turn, span);
      } catch (error) {
        if (!signal.aborted) throw error;
        wasCut = true;
        throw signal.reason instanceof DomainError ? signal.reason : new ClientGone();
      } finally {
        clearTimeout(timer);
      }
      const snapshot = await complete(turn);
      used = turn.meter.total(false);
      record(turn, span, "completed", used);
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
        () => {
          used = turn.meter.total(wasCut);
          record(turn, span, isAbort ? "aborted" : "failed", used);
        },
        (cause: unknown) => {
          log.error({ err: cause, turnId }, "Could not settle an AI turn; the sweep will");
        },
      );
    }
    // First, so that a client that reacts to the last event finds the project free.
    await lock.release();
    if (last?.event === "snapshot") await sandboxes.push(projectId);
    if (used && sum(used) > 0) {
      const { wasCutShort, isOutOfTokens } = turn;
      const cut = { ...(wasCutShort && { wasCutShort }), ...(isOutOfTokens && { isOutOfTokens }) };
      await events.send({ event: "usage", data: { tokens: sum(used), ...cut } });
    }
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
