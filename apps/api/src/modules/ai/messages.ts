import type { ChatMessage, ListMessagesInput } from "@forge/shared";
import type { PrismaClient } from "../../lib/prisma.ts";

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
    omit: { projectId: true, toolCalls: true },
  });
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}
