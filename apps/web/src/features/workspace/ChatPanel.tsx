import { type AiToolName, type ChatMessage, chatMessageSchema, chatRequestSchema } from "@forge/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowUp, Check, LoaderCircle, Square, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useApi, useUser } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { LoadError, Loading, Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";
import { useMembers } from "../members/MembersDialog.tsx";
import type { Generation, LiveTurn, ToolCall } from "./useGeneration.ts";

const PAGE = 50;

const TOOLS: Record<AiToolName, string> = {
  read_files: "Reading files",
  write_file: "Writing a file",
  delete_file: "Deleting a file",
  list_files: "Looking through the project",
};

const DISCARDED = "File changes from this turn were discarded.";

/** Oldest first. */
function useMessages(projectId: string) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: keys.messages(projectId),
    queryFn: ({ pageParam, signal }) => {
      const before = pageParam === undefined ? "" : `&before=${String(pageParam)}`;
      const url = `/api/projects/${projectId}/messages?limit=${String(PAGE)}${before}`;
      return api.json(url, chatMessageSchema.array(), { signal });
    },
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => (page.length < PAGE ? undefined : page.at(-1)?.seq),
  });
}

function UserMessage({ author, children }: { author?: string | undefined; children: string }) {
  return (
    <div className="ml-8 rounded-lg bg-brand-50 px-3 py-2">
      {author !== undefined && <p className="mb-0.5 text-xs font-medium text-ink-500">{author}</p>}
      <p className="wrap-break-word whitespace-pre-wrap">{children}</p>
    </div>
  );
}

function Reply({ note, children }: { note?: string | undefined; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      {children}
      {note !== undefined && <p className="text-ink-500">{note}</p>}
    </div>
  );
}

const Text = ({ children }: { children: string }) =>
  children === "" ? null : <p className="leading-relaxed wrap-break-word whitespace-pre-wrap">{children}</p>;

function noteOf({ status, content, snapshotId }: ChatMessage): string | undefined {
  if (status === "ABORTED") return `Stopped. ${DISCARDED}`;
  if (status === "FAILED") return `This turn did not finish. ${DISCARDED}`;
  if (snapshotId !== null) return "Saved as a new version.";
  return content === "" ? "No reply." : undefined;
}

const TOOL_ICONS: Record<ToolCall["status"], ReactNode> = {
  started: <LoaderCircle className="size-3.5 motion-safe:animate-spin" />,
  completed: <Check className="size-3.5 text-brand-600" />,
  failed: <X className="size-3.5 text-danger-600" />,
};

function Live({ turn: { message, reply, toolCalls, isStopped }, isRunning }: { turn: LiveTurn; isRunning: boolean }) {
  return (
    <>
      <UserMessage>{message}</UserMessage>
      <Reply note={isStopped ? `Stopped. ${DISCARDED}` : undefined}>
        <Text>{reply}</Text>
        {toolCalls.length > 0 && (
          <ul className="flex flex-col gap-1 text-ink-500">
            {toolCalls.map(({ id, name, status }) => (
              <li key={id} className="flex items-center gap-2">{TOOL_ICONS[status]}<span>{TOOLS[name]}</span></li>
            ))}
          </ul>
        )}
        {isRunning && reply === "" && toolCalls.length === 0 && (
          <p role="status" className="text-ink-500 motion-safe:animate-pulse">Thinking…</p>
        )}
      </Reply>
    </>
  );
}

function Composer({ generation: { isRunning, send, stop } }: { generation: Generation }) {
  const [text, setText] = useState("");
  const isValid = text.trim() !== "" && chatRequestSchema.safeParse({ message: text }).success;
  const submit = async () => {
    if (!isValid || isRunning) return;
    setText("");
    const isAccepted = await send(text);
    if (!isAccepted) setText((typed) => (typed === "" ? text : typed));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void submit();
  };
  return (
    <form
      className="rounded-lg border border-line bg-white p-2 focus-within:border-brand-600"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <textarea
        aria-label="Message"
        placeholder="Describe a change"
        rows={3}
        value={text}
        onChange={(event) => { setText(event.target.value); }}
        onKeyDown={onKeyDown}
        className="block w-full resize-none px-1 outline-none placeholder:text-ink-500"
      />
      <div className="flex items-center justify-end gap-3">
        {text.length > 8000 && (
          <span className="text-danger-600">{text.length.toLocaleString("en")} of 8,000 characters</span>
        )}
        {isRunning ? (
          <Button onClick={stop}><Square className="size-3 fill-current" />Stop</Button>
        ) : (
          <Button type="submit" look="primary" disabled={!isValid}><ArrowUp className="size-4" />Send</Button>
        )}
      </div>
    </form>
  );
}

export function ChatPanel({
  projectId,
  generation,
  canEdit,
}: {
  projectId: string;
  generation: Generation;
  canEdit: boolean;
}) {
  const user = useUser();
  const history = useMessages(projectId);
  const members = useMembers(projectId);
  const { turn, isRunning, error } = generation;
  const messages = (history.data?.pages ?? []).flat().reverse();

  // Once the turn has been saved and loaded, that is what is shown.
  const isSaved =
    !isRunning &&
    turn !== undefined &&
    messages.some(
      ({ seq, role, authorId, content }) =>
        seq > turn.afterSeq && role === "USER" && authorId === user.id && content === turn.message,
    );
  const live = isSaved ? undefined : turn;

  const authorOf = ({ authorId }: ChatMessage) => {
    if (authorId === user.id) return undefined;
    return members.data?.find(({ userId }) => userId === authorId)?.name ?? "Former member";
  };

  // Follows the conversation, unless the user has scrolled up.
  const list = useRef<HTMLDivElement>(null);
  const isAtEnd = useRef(true);
  const newestSeq = messages.at(-1)?.seq;
  useEffect(() => {
    if (list.current && isAtEnd.current) list.current.scrollTop = list.current.scrollHeight;
  }, [newestSeq, live, error]);

  return (
    <section
      aria-label="Chat"
      className="flex min-h-0 shrink-0 flex-col border-line bg-canvas max-lg:h-2/5 max-lg:border-t lg:w-96 lg:border-r"
    >
      <div
        ref={list}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
          isAtEnd.current = scrollHeight - scrollTop - clientHeight < 40;
        }}
      >
        {history.isPending && <Loading />}
        {history.error && !history.data && (
          <LoadError message={messageOf(history.error)} onRetry={() => { void history.refetch(); }} />
        )}
        {history.hasNextPage && (
          <Button disabled={history.isFetchingNextPage} onClick={() => { void history.fetchNextPage(); }}>
            Load earlier messages
          </Button>
        )}
        {history.data && messages.length === 0 && !live && (
          <p className="my-auto text-center text-ink-500">
            {canEdit ? "Describe the app you want to build." : "There are no messages yet."}
          </p>
        )}
        {messages.map((message) =>
          message.role === "USER" ? (
            <UserMessage key={message.id} author={authorOf(message)}>{message.content}</UserMessage>
          ) : (
            <Reply key={message.id} note={noteOf(message)}><Text>{message.content}</Text></Reply>
          ),
        )}
        {live && <Live turn={live} isRunning={isRunning} />}
      </div>
      <div className="p-3 pt-0">
        {error !== undefined && <Notice className="mb-2">{error}</Notice>}
        {canEdit ? (
          <Composer generation={generation} />
        ) : (
          <p className="py-2 text-ink-500">You can read this project. Ask an owner if you want to edit it.</p>
        )}
      </div>
    </section>
  );
}
