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
}

/** A turn that was started here, until the saved one has been loaded. */
export interface LiveTurn {
  message: string;
  reply: string;
  toolCalls: ToolCall[];
  isStopped: boolean;
  /** The last message before this turn. Later ones can be its saved form. */
  afterSeq: number;
}

/** Files that the turn changed but has not committed. Null means deleted. */
export type StagedFiles = Readonly<Record<string, string | null>>;

interface State {
  isRunning: boolean;
  turn: LiveTurn | undefined;
  staged: StagedFiles;
  /** Why the last turn failed or was refused. */
  error: string | undefined;
}

type Action =
  | { type: "start"; message: string }
  | { type: "accepted"; afterSeq: number }
  | { type: "refused"; error: string | undefined }
  | { type: "event"; event: ChatEvent }
  | { type: "end"; isStopped: boolean; error?: string | undefined };

const IDLE: State = { isRunning: false, turn: undefined, staged: {}, error: undefined };

function withTool(calls: ToolCall[], { toolCallId: id, name, status }: { toolCallId: string; name: AiToolName; status: ToolCall["status"] }): ToolCall[] {
  const call = { id, name, status };
  return calls.some((one) => one.id === id)
    ? calls.map((one) => (one.id === id ? call : one))
    : [...calls, call];
}

function applyEvent(state: State, { event, data }: ChatEvent): State {
  const { turn } = state;
  if (!turn) return state;
  switch (event) {
    case "message": return { ...state, turn: { ...turn, reply: turn.reply + data.delta } };
    case "tool": return { ...state, turn: { ...turn, toolCalls: withTool(turn.toolCalls, data) } };
    case "file": {
      const content = data.action === "write" ? data.content : null;
      return { ...state, staged: { ...state.staged, [data.path]: content } };
    }
    case "snapshot": return { ...state, staged: {} }; // they are in the head now
    case "error": return { ...state, staged: {}, error: data.message };
  }
}

function reduce(state: State, action: Action): State {
  switch (action.type) {
    case "start": {
      const { message } = action;
      const turn = { message, reply: "", toolCalls: [], isStopped: false, afterSeq: Infinity };
      return { ...IDLE, isRunning: true, turn };
    }
    case "accepted":
      return { ...state, turn: state.turn && { ...state.turn, afterSeq: action.afterSeq } };
    case "refused": return { ...IDLE, error: action.error };
    case "event": return applyEvent(state, action.event);
    case "end":
      return {
        isRunning: false,
        turn: state.turn && { ...state.turn, isStopped: action.isStopped },
        staged: {},
        error: state.error ?? action.error,
      };
  }
}

export type MessagePages = InfiniteData<ChatMessage[], number | undefined>;

export interface Generation extends State {
  /** Resolves when the turn is over: to false if it was refused, so nothing was sent. */
  send: (message: string) => Promise<boolean>;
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

  const send = useCallback(async (message: string) => {
    if (running.current) return false;
    const controller = new AbortController();
    const { signal } = controller;
    running.current = controller;
    const queryKey = keys.messages(projectId);
    const written = new Map<string, string>();
    let isAccepted = false;
    let error: string | undefined;
    dispatch({ type: "start", message });
    try {
      const url = `/api/projects/${projectId}/chat/stream`;
      const events = await api.stream(url, chatEventSchema, { method: "POST", body: { message }, signal });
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
