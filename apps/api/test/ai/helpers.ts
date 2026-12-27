import type { AddressInfo } from "node:net";
import { type ChatEvent, chatEventSchema, type Project } from "@forge/shared";
import type { FastifyInstance } from "fastify";
import { onTestFinished, vi } from "vitest";
import { buildApp } from "../../src/app.ts";
import type { ChatModel } from "../../src/modules/ai/model.ts";
import { type Actor, createActor, createProject, testConfig } from "../helpers.ts";

export const chatUrl = (projectId: string) => `/api/projects/${projectId}/chat/stream`;

export interface Workspace {
  app: FastifyInstance;
  ada: Actor;
  project: Project;
}

/** An app that uses this model, and a project to chat in. */
export async function startWorkspace(model: ChatModel, config = testConfig): Promise<Workspace> {
  const app = await buildApp(config, { model });
  onTestFinished(() => app.close());
  await app.ready();
  const ada = await createActor(app);
  return { app, ada, project: await createProject(ada) };
}

/** Reads the frames of an SSE body. Comments, such as heartbeats, are skipped. */
export function parseEvents(body: string): ChatEvent[] {
  return body
    .split("\n\n")
    .filter((frame) => frame.startsWith("event: "))
    .map((frame) => {
      const [, event, data] = /^event: (.+)\ndata: (.+)$/.exec(frame) ?? [];
      return chatEventSchema.parse({ event, data: JSON.parse(data ?? "") as unknown });
    });
}

/** Runs a whole turn, and returns its events. */
export async function chat(actor: Actor, projectId: string, message = "Hi", think = false): Promise<ChatEvent[]> {
  const response = await actor.send("POST", chatUrl(projectId), { message, ...(think && { think }) });
  if (response.statusCode !== 200) throw new Error(`Not started: ${response.body}`);
  return parseEvents(response.body);
}

/** Starts a turn over a real connection, which a test can drop midway. */
export async function openChat({ app, ada, project }: Workspace, message = "Hi", think = false) {
  if (!app.server.listening) await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address() as AddressInfo;
  const connection = new AbortController();
  const response = await fetch(`http://127.0.0.1:${String(port)}${chatUrl(project.id)}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: ada.authorization },
    body: JSON.stringify({ message, think }),
    signal: connection.signal,
  });
  let received = "";
  const ended = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of response.body ?? []) {
      received += decoder.decode(chunk as Uint8Array, { stream: true });
    }
  })().catch(() => undefined); // dropped on purpose
  const events = () => parseEvents(received.slice(0, received.lastIndexOf("\n\n") + 2));
  return {
    status: response.status,
    events,
    ended,
    drop: () => { connection.abort(); },
    until: (seen: (event: ChatEvent) => boolean) =>
      vi.waitFor(() => {
        if (!events().some(seen)) throw new Error("The event has not arrived");
      }, 5000),
  };
}

/** Everything a turn leaves behind in the database. */
export async function recordOf({ app, project }: Workspace) {
  const projectId = project.id;
  const [messages, usage, snapshots] = await Promise.all([
    app.prisma.chatMessage.findMany({ where: { projectId }, orderBy: { seq: "asc" } }),
    app.prisma.usageLog.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } }),
    app.prisma.projectSnapshot.findMany({ where: { projectId }, orderBy: { version: "asc" } }),
  ]);
  return { messages, usage, snapshots };
}

/** Waits until every turn has been charged, which happens after a client has gone. */
export function settled(workspace: Workspace) {
  return vi.waitFor(async () => {
    const record = await recordOf(workspace);
    if (record.usage.length === 0 || record.usage.some((row) => row.settledAt === null)) {
      throw new Error("Not settled");
    }
    return record;
  }, 5000);
}

export const readContent = async ({ ada, project }: Workspace, path: string) => {
  const url = `/api/projects/${project.id}/files/content?path=${encodeURIComponent(path)}`;
  const response = await ada.send("GET", url);
  return response.statusCode === 200 ? response.json<{ content: string }>().content : undefined;
};
