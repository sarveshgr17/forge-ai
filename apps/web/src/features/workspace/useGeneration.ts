import { type AiToolName, type ChatEvent, chatEventSchema, type ChatMessage } from "@forge/shared";
import { type InfiniteData, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { useApi } from "../../app/services.ts";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";
import { headIn, rememberContent, useRefreshHead } from "./queries.ts";

export interface ToolCall {
  id: string;
  name: AiToolName;
  status: "started" | "completed" | "failed";
  /** Missing until the model has said which, and from older servers. */
  paths?: string[] | undefined;
}

export type Check = Extract<ChatEvent, { event: "check" }>["data"]["status"];

/** One call to the model, and the tools that it used. */
export interface TurnStep {
  step: number;
  /** A summary, which is never saved (D92). Empty if there is none. */
  thinking: string;
  toolCalls: ToolCall[];
  /** Whether the app could be built after this step, if that was checked. */
  check?: Check | undefined;
}

/** How a turn ended. It is unknown if the connection broke, as the server may have committed. */
export type Outcome =
  | { type: "committed"; version?: number | undefined }
  | { type: "unchanged" | "stopped" | "failed" | "unknown" };

/** A turn that was started here, until the saved one has been loaded. */
export interface LiveTurn {
  message: string;
  isThink: boolean;
  reply: string;
  steps: TurnStep[];
  /** Whether that is the last thing that it was seen to do. */
  isThinking: boolean;
  /** The model went silent, and its step starts over. */
  isRetrying: boolean;
  outcome?: Outcome | undefined;
  /** What it cost, once it is over. */
  tokens?: number | undefined;
  wasCutShort?: boolean | undefined;
  isOutOfTokens?: boolean | undefined;
  /** The last message before this turn. Later ones can be its saved form. */
  afterSeq: number;
}

/** Files that the turn changed but has not committed. Null means deleted. */
export type StagedFiles = Readonly<Record<string, string | null>>;

interface State {
  isRunning: boolean;
  turn: LiveTurn | undefined;
  staged: StagedFiles;
  /** What was staged before the latest step, which can start over. */
  before: { step: number; staged: StagedFiles };
  /** Why the last turn failed or was refused. */
  error: string | undefined;
}

type Action =
  | { type: "start"; message: string; isThink: boolean }
  | { type: "accepted"; afterSeq: number }
  | { type: "refused"; error: string | undefined }
  | { type: "event"; event: ChatEvent }
  | { type: "end"; isStopped: boolean; error?: string | undefined };

const IDLE: State = { isRunning: false, turn: undefined, staged: {}, before: { step: 0, staged: {} }, error: undefined };

/** Changes a step, which is new if there is none of that number. Without one it is the latest. */
function withStep(steps: TurnStep[], number: number | undefined, change: (step: TurnStep) => TurnStep): TurnStep[] {
  const step = number ?? steps.at(-1)?.step ?? 1;
  return steps.some((one) => one.step === step)
    ? steps.map((one) => (one.step === step ? change(one) : one))
    : [...steps, change({ step, thinking: "", toolCalls: [] })];
}

type ToolData = Extract<ChatEvent, { event: "tool" }>["data"];

function withTool(steps: TurnStep[], { toolCallId: id, name, status, paths, step: number }: ToolData): TurnStep[] {
  const known = steps.find(({ toolCalls }) => toolCalls.some((one) => one.id === id));
  return withStep(steps, known?.step ?? number, (step) => ({
    ...step,
    toolCalls: known
      ? step.toolCalls.map((one) => (one.id === id ? { id, name, status, paths: paths ?? one.paths } : one))
      : [...step.toolCalls, { id, name, status, paths }],
  }));
}

function applyEvent(current: State, { event, data }: ChatEvent): State {
  if (!current.turn) return current;
  const turn = { ...current.turn, isThinking: event === "reasoning", isRetrying: event === "retry" };
  const step = "step" in data ? data.step ?? 0 : 0;
  // A step names its tools before their files arrive.
  const state = step > current.before.step ? { ...current, before: { step, staged: current.staged } } : current;
  switch (event) {
    case "message": return { ...state, turn: { ...turn, reply: turn.reply + data.delta } };
    case "reasoning": {
      const add = (step: TurnStep) => ({ ...step, thinking: step.thinking + data.delta });
      return { ...state, turn: { ...turn, steps: withStep(turn.steps, data.step, add) } };
    }
    case "tool": return { ...state, turn: { ...turn, steps: withTool(turn.steps, data) } };
    case "check": {
      const set = (step: TurnStep) => ({ ...step, check: data.status });
      return { ...state, turn: { ...turn, steps: withStep(turn.steps, data.step, set) } };
    }
    case "retry":
      return {
        ...state,
        staged: state.before.step === step ? state.before.staged : state.staged,
        turn: { ...turn, reply: turn.reply.slice(0, data.replyLength), steps: turn.steps.filter((one) => one.step < step) },
      };
    case "usage": {
      const { tokens, wasCutShort, isOutOfTokens } = data;
      return { ...state, turn: { ...turn, tokens, wasCutShort, isOutOfTokens } };
    }
    case "file": {
      const content = data.action === "write" ? data.content : null;
      return { ...state, turn, staged: { ...state.staged, [data.path]: content } };
    }
    case "snapshot": // the files are in the head now
      return { ...state, staged: {}, turn: { ...turn, outcome: { type: "committed", version: data.version } } };
    case "error":
      return { ...state, staged: {}, turn: { ...turn, outcome: { type: "failed" } }, error: data.message };
  }
}

function reduce(state: State, action: Action): State {
  switch (action.type) {
    case "start": {
      const { message, isThink } = action;
      const turn = { message, isThink, reply: "", steps: [], isThinking: false, isRetrying: false, afterSeq: Infinity };
      return { ...IDLE, isRunning: true, turn };
    }
    case "accepted":
      return { ...state, turn: state.turn && { ...state.turn, afterSeq: action.afterSeq } };
    case "refused": return { ...IDLE, error: action.error };
    case "event": return applyEvent(state, action.event);
    case "end": {
      const type = action.isStopped ? "stopped" : action.error === undefined ? "unchanged" : "unknown";
      return {
        ...IDLE,
        // What the server said comes first.
        turn: state.turn && { ...state.turn, isThinking: false, isRetrying: false, outcome: state.turn.outcome ?? { type } },
        error: state.error ?? action.error,
      };
    }
  }
}

export type MessagePages = InfiniteData<ChatMessage[], number | undefined>;

export interface Generation extends State {
  /** Resolves when the turn is over: to false if it was refused, so nothing was sent. */
  send: (message: string, isThink: boolean) => Promise<boolean>;
  stop: () => void;
}

/** Runs AI turns. Leaving the project ends the turn, as closing the page would (D3). */
export function useGeneration(projectId: string): Generation {
  const api = useApi();
  const queryClient = useQueryClient();
  const refreshHead = useRefreshHead(projectId);
  const [state, dispatch] = useReducer(reduce, IDLE);
  const running = useRef<AbortController>(undefined);
  useEffect(() => () => { running.current?.abort(); }, []);

  const send = useCallback(async (message: string, isThink: boolean) => {
    if (running.current) return false;
    const controller = new AbortController();
    const { signal } = controller;
    running.current = controller;
    const queryKey = keys.messages(projectId);
    const written = new Map<string, string>();
    let isAccepted = false;
    let error: string | undefined;
    dispatch({ type: "start", message, isThink });
    try {
      const url = `/api/projects/${projectId}/chat/stream`;
      const body = { message, ...(isThink && { think: true }) };
      const events = await api.stream(url, chatEventSchema, { method: "POST", body, signal });
      isAccepted = true;
      // The server has saved every earlier turn by now, also one that was stopped here.
      await queryClient.invalidateQueries({ queryKey });
      const newest = queryClient.getQueryData<MessagePages>(queryKey)?.pages[0]?.[0];
      dispatch({ type: "accepted", afterSeq: newest?.seq ?? 0 });
      for await (const event of events) {
        if (event.event === "file") {
          if (event.data.action === "write") written.set(event.data.path, event.data.content);
          else written.delete(event.data.path);
        }
        // Some of it may not have been saved. The rest is loaded again.
        if (event.event === "retry") written.clear();
        if (event.event === "snapshot") {
          // The new head first, so that the files do not go back for a moment.
          await refreshHead();
          if (headIn(queryClient, projectId)?.id === event.data.snapshotId) {
            for (const [path, content] of written) rememberContent(queryClient, { projectId, path, content });
          }
        }
        dispatch({ type: "event", event });
      }
    } catch (cause) {
      if (!signal.aborted) {
        error = isAccepted
          ? "The connection was lost, so this turn may not have finished."
          : messageOf(cause);
      }
    } finally {
      running.current = undefined;
    }
    if (isAccepted || signal.aborted) dispatch({ type: "end", isStopped: signal.aborted, error });
    else dispatch({ type: "refused", error });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey }),
      queryClient.invalidateQueries({ queryKey: keys.billing }),
      refreshHead(),
    ]);
    return isAccepted || signal.aborted;
  }, [api, projectId, queryClient, refreshHead]);

  const stop = useCallback(() => { running.current?.abort(); }, []);
  return { ...state, send, stop };
}
