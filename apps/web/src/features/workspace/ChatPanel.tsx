import { type ChatMessage, chatMessageSchema, type SnapshotDetail } from "@forge/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowUp, Square } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useApi, useUser } from "../../app/services.ts";
import { BRAND } from "../../brand/brand.ts";
import { LogoMark } from "../../brand/Logo.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { LoadError, Loading, Notice } from "../../components/ui/Notice.tsx";
import { Tip } from "../../components/ui/Tip.tsx";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";
import { useAutoHeight } from "../../lib/useAutoHeight.ts";
import { useSpeechInput } from "../../lib/useSpeechInput.ts";
import { VerifyNotice } from "../auth/VerifyNotice.tsx";
import { percentOf } from "../billing/percent.ts";
import { UsageLine } from "../billing/UsageLine.tsx";
import { useBilling } from "../billing/useBilling.ts";
import { useMembers } from "../members/MembersDialog.tsx";
import { isPrompt } from "../projects/prompt.ts";
import { DictateButton, onEnter, TooLong } from "../projects/PromptBox.tsx";
import { type Think, ThinkToggle, useThink } from "../projects/ThinkToggle.tsx";
import { activityOf } from "./activity.ts";
import { ActivityDrawer, type FileAccess, ThoughtSummary } from "./ActivityDrawer.tsx";
import { Markdown } from "./Markdown.tsx";
import { savedSteps, UnfinishedNotice } from "./Timeline.tsx";
import type { Generation, LiveTurn, Outcome, TurnStep } from "./useGeneration.ts";

const PAGE = 50;
/** What the server sets aside for a reply. With fewer left for the day it refuses a message. */
const STEP_TOKENS = 32_768;

const SUGGESTIONS = [
  "Build a to-do list that I can filter",
  "Make a landing page for a coffee shop",
  "Create a dashboard with example data",
];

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
    <div className="flex max-w-[88%] flex-col self-end">
      {author !== undefined && <p className="mr-2 mb-1 self-end text-xs text-fg-3">{author}</p>}
      <p className="self-end rounded-[20px] rounded-br-md bg-fg/[0.07] px-4 py-2.5 leading-relaxed wrap-break-word whitespace-pre-wrap text-fg">
        {children}
      </p>
    </div>
  );
}

function Reply({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5">
      <p className="flex items-center gap-2 text-xs font-medium text-fg-3"><LogoMark className="size-4" />{BRAND}</p>
      {children}
    </div>
  );
}

const Text = ({ children }: { children: string }) => (children === "" ? null : <Markdown>{children}</Markdown>);

function outcomeOf({ status, snapshotId, snapshotVersion }: ChatMessage): Outcome {
  if (status === "ABORTED") return { type: "stopped" };
  if (status === "FAILED") return { type: "failed" };
  if (snapshotId === null) return { type: "unchanged" };
  return { type: "committed", version: snapshotVersion ?? undefined };
}

/** A reply that is over. `live` is what was seen of it here, which includes what the AI thought. */
function SavedReply({ message, live, files, cost, onContinue }: {
  message: ChatMessage;
  cost: string | undefined;
  /** Only for the last message, and if there are tokens left. */
  onContinue: (() => void) | undefined;
  live: TurnStep[] | undefined;
  files: FileAccess;
}) {
  const steps = savedSteps(message.toolCalls, message.checks, live);
  const activity = activityOf(steps, {}, false);
  return (
    <Reply>
      <ThoughtSummary activity={activity} />
      <ActivityDrawer
        activity={activity}
        outcome={outcomeOf(message)}
        cost={cost}
        isEmpty={message.content === "" && steps.length === 0}
        snapshotId={message.snapshotId}
        files={files}
      />
      <Text>{message.content}</Text>
      {message.status === "COMPLETED" && (
        <UnfinishedNotice
          steps={steps}
          isThink={message.isThink}
          wasCutShort={message.wasCutShort}
          isOutOfTokens={message.isOutOfTokens}
          onContinue={onContinue}
        />
      )}
    </Reply>
  );
}

function Live({
  turn: { message, isThink, reply, steps, isThinking, isRetrying, outcome, wasCutShort, isOutOfTokens },
  isRunning,
  files,
  cost,
}: {
  turn: LiveTurn;
  cost: string | undefined;
  isRunning: boolean;
  files: FileAccess;
}) {
  const activity = activityOf(steps, files.staged, isRunning);
  const isBusy = isThinking || steps.some(
    ({ toolCalls, check }) => check === "started" || toolCalls.some(({ status }) => status === "started"),
  );
  return (
    <>
      <UserMessage>{message}</UserMessage>
      <Reply>
        <ThoughtSummary activity={activity} isRunning={isRunning} isThinking={isThinking} />
        <ActivityDrawer
          activity={activity}
          outcome={outcome}
          cost={cost}
          isEmpty={reply === "" && steps.length === 0}
          files={files}
        />
        <Text>{reply}</Text>
        {isRunning && !isBusy && !outcome && <p role="status" className="shimmer-text w-fit">{isRetrying ? "The AI went silent. Trying again…" : "Working…"}</p>}
        {(outcome?.type === "committed" || outcome?.type === "unchanged") && (
          <UnfinishedNotice steps={steps} isThink={isThink} wasCutShort={wasCutShort} isOutOfTokens={isOutOfTokens} />
        )}
      </Reply>
    </>
  );
}

function Composer({
  generation: { isRunning, send, stop },
  think,
  text,
  onChange,
  firstPrompt,
  startsWithThink,
  onFirstPrompt,
}: {
  generation: Generation;
  think: Think;
  text: string;
  onChange: (change: (text: string) => string) => void;
  firstPrompt: string | undefined;
  startsWithThink: boolean;
  onFirstPrompt: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(field, text);
  const speech = useSpeechInput((phrase) => { onChange((typed) => (typed === "" ? phrase : `${typed} ${phrase}`)); });
  const isValid = isPrompt(text);
  const submit = async () => {
    if (!isValid || isRunning) return;
    onChange(() => "");
    const isAccepted = await send(text, think.isOn);
    if (!isAccepted) onChange((typed) => (typed === "" ? text : typed));
  };

  // What the project was created for.
  useEffect(() => {
    if (firstPrompt === undefined) return;
    let isCurrent = true;
    // Later, because in development React runs every effect twice at first, and leaving ends a turn.
    queueMicrotask(() => {
      if (!isCurrent) return;
      onFirstPrompt();
      void send(firstPrompt, startsWithThink).then((isAccepted) => {
        if (!isAccepted) onChange((typed) => (typed === "" ? firstPrompt : typed));
      });
    });
    return () => { isCurrent = false; };
  }, [firstPrompt, startsWithThink, onFirstPrompt, onChange, send]);

  return (
    <form
      className="rounded-[22px] bg-surface p-2 shadow-surface ring-1 ring-line transition-shadow focus-within:ring-2 focus-within:ring-accent/30"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <textarea
        ref={field}
        aria-label="Message"
        placeholder={`Ask ${BRAND} to change something…`}
        rows={1}
        value={text}
        onChange={(event) => { onChange(() => event.target.value); }}
        onKeyDown={onEnter(() => { void submit(); })}
        className="block max-h-[30svh] min-h-10 w-full resize-none bg-transparent px-2.5 pt-2 text-fg outline-none placeholder:text-fg-4"
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <ThinkToggle think={think} />
        <span className="ml-auto" />
        <TooLong text={text} />
        <DictateButton speech={speech} />
        {isRunning ? (
          <Tip label="Stop">
            <Button look="primary" size="icon" aria-label="Stop" onClick={stop}><Square className="size-3 fill-current" /></Button>
          </Tip>
        ) : (
          <Button type="submit" look="primary" size="icon" aria-label="Send" disabled={!isValid}>
            <ArrowUp className="size-[17px]" strokeWidth={2.4} />
          </Button>
        )}
      </div>
      {speech.error !== undefined && <p role="alert" className="px-2 pt-1 text-xs text-danger-fg">{speech.error}</p>}
    </form>
  );
}

export function ChatPanel({
  projectId,
  head,
  generation,
  canEdit,
  firstPrompt,
  startsWithThink,
  onFirstPrompt,
  onOpenFile,
}: {
  projectId: string;
  head: SnapshotDetail;
  generation: Generation;
  canEdit: boolean;
  /** Sent as soon as the project is open. */
  firstPrompt: string | undefined;
  /** Whether that one thinks. The switch then stays on. */
  startsWithThink: boolean;
  onFirstPrompt: () => void;
  onOpenFile: (path: string) => void;
}) {
  const [text, setText] = useState("");
  const [wantsThink, setWantsThink] = useState(startsWithThink);
  const think = useThink(wantsThink, setWantsThink);
  const usage = useBilling().data?.usage;
  const user = useUser();
  const history = useMessages(projectId);
  const members = useMembers(projectId);
  const { turn, isRunning, staged, error, send } = generation;
  const hasTokens = !usage || usage.limitTokens - usage.usedTokens > STEP_TOKENS;
  const costOf = (tokens = 0) => (usage && tokens > 0 ? percentOf(tokens, usage.limitTokens) : undefined);
  const goOn = canEdit && user.isEmailVerified && !isRunning && hasTokens
    ? () => { void send("continue", think.isOn); }
    : undefined;
  const files: FileAccess = { projectId, head, staged, onOpenFile };
  const messages = (history.data?.pages ?? []).flat().reverse();
  /** The limit is the user's own, so what others used is no share of it. */
  const ownTurns = new Set(messages.filter(({ authorId }) => authorId === user.id).map(({ turnId }) => turnId));

  // Once the turn has been saved and loaded, that is what is shown.
  const saved = isRunning || !turn
    ? undefined
    : messages.find(
      ({ seq, role, authorId, content }) =>
        seq > turn.afterSeq && role === "USER" && authorId === user.id && content === turn.message,
    );
  const live = saved ? undefined : turn;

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
    <div className="flex h-full min-h-0 flex-col">
      <div
        ref={list}
        // `relative` keeps what is positioned in here, such as hidden labels, from making the page scroll.
        className="relative flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-5"
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
          isAtEnd.current = scrollHeight - scrollTop - clientHeight < 40;
        }}
      >
        {history.isPending && <Loading />}
        {history.error && !history.data && (
          <LoadError message={messageOf(history.error)} onRetry={() => { void history.refetch(); }} />
        )}
        {history.hasNextPage && (
          <Button size="sm" className="self-center" disabled={history.isFetchingNextPage} onClick={() => { void history.fetchNextPage(); }}>
            Load earlier messages
          </Button>
        )}
        {history.data && messages.length === 0 && !live && (
          <div className="my-auto flex flex-col items-center gap-1 py-8 text-center">
            <LogoMark className="mb-3 size-10" />
            <p className="font-medium text-fg-heading">
              {canEdit ? "Describe the app you want to build." : "There are no messages yet."}
            </p>
            {canEdit && (
              <>
                <p className="text-fg-3">Files show up as they are written.</p>
                <div className="mt-5 flex flex-col items-center gap-2">
                  {SUGGESTIONS.map((suggestion) => (
                    <Button key={suggestion} size="sm" className="font-normal" onClick={() => { setText(suggestion); }}>
                      {suggestion}
                    </Button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {messages.map((message) =>
          message.role === "USER" ? (
            <UserMessage key={message.id} author={authorOf(message)}>{message.content}</UserMessage>
          ) : (
            <SavedReply
              key={message.id}
              message={message}
              live={message.turnId === saved?.turnId ? turn?.steps : undefined}
              files={files}
              cost={ownTurns.has(message.turnId) ? costOf(message.tokens) : undefined}
              onContinue={message === messages.at(-1) ? goOn : undefined}
            />
          ),
        )}
        {live && <Live turn={live} isRunning={isRunning} files={files} cost={costOf(live.tokens)} />}
      </div>
      <div className="p-3 pt-0">
        {canEdit && <VerifyNotice className="mb-2" />}
        {error !== undefined && user.isEmailVerified && <Notice className="mb-2">{error}</Notice>}
        {canEdit ? (
          <>
            <Composer
              generation={generation}
              think={think}
              text={text}
              onChange={setText}
              firstPrompt={firstPrompt}
              startsWithThink={startsWithThink}
              onFirstPrompt={onFirstPrompt}
            />
            {usage && <UsageLine usage={usage} />}
          </>
        ) : (
          <p className="py-2 text-center text-fg-3">You can read this project. Ask an owner if you want to edit it.</p>
        )}
      </div>
    </div>
  );
}
