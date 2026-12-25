import type { TurnStatus } from "@forge/shared";
import type { ModelMessage } from "ai";
import { z } from "zod";
import type { PrismaClient } from "../../lib/prisma.ts";
import { estimateTokens } from "./meter.ts";

/** How much of the conversation is sent with each request. */
export const HISTORY_TOKENS = 30_000;
const MAX_TURNS = 50;

export interface PastTurn {
  user: string;
  assistant: string;
  status: TurnStatus;
  changedPaths: string[];
}

/** What `ChatMessage.toolCalls` holds: names, paths and outcomes, but no file content. */
export const toolCallRecordSchema = z.object({
  name: z.string(),
  paths: z.array(z.string()),
  status: z.enum(["completed", "failed"]),
});
export type ToolCallRecord = z.infer<typeof toolCallRecordSchema>;

function changedPaths(toolCalls: unknown): string[] {
  const { data = [] } = z.array(toolCallRecordSchema).safeParse(toolCalls);
  const changes = data.filter(
    ({ name, status }) => status === "completed" && (name === "write_file" || name === "delete_file"),
  );
  return [...new Set(changes.flatMap(({ paths }) => paths))];
}

/** The project's latest turns, oldest first. */
export async function loadTurns(prisma: PrismaClient, projectId: string): Promise<PastTurn[]> {
  const rows = await prisma.chatMessage.findMany({
    where: { projectId },
    orderBy: { seq: "desc" },
    take: MAX_TURNS * 2, // both messages of a turn are saved together
  });
  const turns: PastTurn[] = [];
  for (const row of rows.reverse()) {
    if (row.role === "USER") {
      turns.push({ user: row.content, assistant: "", status: row.status, changedPaths: [] });
      continue;
    }
    const turn = turns.at(-1);
    if (!turn) continue;
    turn.assistant = row.content;
    turn.changedPaths = changedPaths(row.toolCalls);
  }
  return turns;
}

function assistantText({ assistant, status, changedPaths: paths }: PastTurn): string {
  if (status !== "COMPLETED") {
    const note = "[This turn did not finish. Any file changes it made were discarded.]";
    return assistant === "" ? note : `${assistant}\n\n${note}`;
  }
  if (assistant !== "") return assistant;
  return paths.length > 0 ? `[Changed ${paths.join(", ")}]` : "[No reply]";
}

/** The newest turns that fit the budget. Turns are kept or dropped whole. */
export function buildHistory(turns: PastTurn[]): ModelMessage[] {
  const messages: ModelMessage[] = [];
  let room = HISTORY_TOKENS;
  for (const turn of turns.toReversed()) {
    const assistant = assistantText(turn);
    room -= estimateTokens(turn.user) + estimateTokens(assistant);
    if (room < 0) break;
    messages.unshift({ role: "user", content: turn.user }, { role: "assistant", content: assistant });
  }
  return messages;
}
