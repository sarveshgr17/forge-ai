import { type ChatMessage, type ChatToolCall, chatToolCallSchema, type ListMessagesInput } from "@forge/shared";
import type { PrismaClient } from "../../lib/prisma.ts";
import { readRecords } from "./context.ts";

/** Leaves out what this version does not know. */
function knownCalls(toolCalls: unknown): ChatToolCall[] {
  if (!Array.isArray(toolCalls)) return [];
  return toolCalls.flatMap((call) => chatToolCallSchema.safeParse(call).data ?? []);
}

/** The saved conversation, newest first. A turn appears in it once it is over. */
export async function listMessages(
  prisma: PrismaClient,
  projectId: string,
  { before, limit }: ListMessagesInput,
): Promise<ChatMessage[]> {
  const rows = await prisma.chatMessage.findMany({
    where: { projectId, ...(before === undefined ? {} : { seq: { lt: before } }) },
    orderBy: { seq: "desc" },
    take: limit,
    omit: { projectId: true },
    include: { snapshot: { select: { version: true } } },
  });
  const usage = await prisma.usageLog.findMany({
    where: { turnId: { in: rows.map(({ turnId }) => turnId) }, settledAt: { not: null } },
    select: { turnId: true, isThink: true, chargedTokens: true },
  });
  const usageOf = new Map(usage.map((row) => [row.turnId, row]));
  const costOf = (turnId: string) => {
    const row = usageOf.get(turnId);
    return row && { isThink: row.isThink, tokens: row.chargedTokens };
  };
  const checksOf = (toolCalls: unknown) => {
    const { checks, wasCutShort, isOutOfTokens } = readRecords(toolCalls);
    return { checks, wasCutShort, isOutOfTokens };
  };
  return rows.map(({ toolCalls, snapshot, ...row }) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
    ...(row.role === "ASSISTANT" && {
      snapshotVersion: snapshot?.version ?? null,
      toolCalls: knownCalls(toolCalls),
      ...checksOf(toolCalls),
      ...costOf(row.turnId),
    }),
  }));
}
