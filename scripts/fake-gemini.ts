// Stands in for Google's API, so that tests of the real server and k6 need no key and cost
// nothing. Point GOOGLE_GENERATIVE_AI_BASE_URL at it.
// Usage: node scripts/fake-gemini.ts   (PORT, FIRST_TOKEN_MS)
import { createServer, type Server, type ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

interface Part { text?: string; functionResponse?: unknown }
interface Body {
  contents?: { role?: string; parts?: Part[] }[];
  generationConfig?: { thinkingConfig?: { includeThoughts?: boolean } };
}

const CHUNK_MS = 20;

/** 960 tokens a step, whether or not some of them are for thinking. */
const frame = (parts: object[], finishReason?: string) => {
  const candidate = { content: { role: "model", parts }, index: 0, ...(finishReason && { finishReason }) };
  const usageMetadata = { promptTokenCount: 900, candidatesTokenCount: 40, thoughtsTokenCount: 20, totalTokenCount: 960 };
  return `data: ${JSON.stringify({ candidates: [candidate], ...(finishReason && { usageMetadata }) })}\n\n`;
};

/** One step of the model: first it writes a file, and once that is done it says so. */
async function answer({ contents = [], generationConfig }: Body, response: ServerResponse, firstTokenMs: number): Promise<void> {
  const last = contents.at(-1)?.parts ?? [];
  await sleep(firstTokenMs);
  response.writeHead(200, { "content-type": "text/event-stream" });
  if (last.some(({ text }) => text?.includes("[hang]"))) {
    response.write(frame([{ text: "Let me think" }]));
    return; // until the caller hangs up
  }
  if (last.some(({ functionResponse }) => functionResponse !== undefined)) {
    for (const text of ["I ", "have ", "updated ", "the ", "app."]) {
      response.write(frame([{ text }]));
      await sleep(CHUNK_MS);
    }
    response.end(frame([{ text: "" }], "STOP"));
    return;
  }
  // Like Google, it only says what it thinks if it is asked to.
  if (generationConfig?.thinkingConfig?.includeThoughts) {
    response.write(frame([{ text: "The page needs the time.", thought: true }]));
    await sleep(CHUNK_MS);
  }
  const isBroken = last.some(({ text }) => text?.includes("[broken]"));
  const args = {
    path: "src/App.tsx",
    content: isBroken
      ? "export default function App() { return <p>{notDefined}</p>; }\n"
      : `export default function App() { return <p>${new Date().toISOString()}</p>; }\n`,
  };
  response.end(frame([{ functionCall: { name: "write_file", args }, thoughtSignature: "ZmFrZQ==" }], "STOP"));
}

/**
 * A message with "[hang]" in it gets the start of a reply, and never the end. One with "[broken]"
 * gets an app that does not build, and the next message, such as the build's output, a good one.
 */
export function createFakeGemini({ firstTokenMs = 0 }: { firstTokenMs?: number } = {}): Server {
  return createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8").on("data", (chunk: string) => { body += chunk; });
    request.on("end", () => {
      if (request.url === "/health") {
        response.end("ok");
      } else if (request.url?.includes(":streamGenerateContent")) {
        answer(JSON.parse(body) as Body, response, firstTokenMs).catch(() => { response.destroy(); });
      } else {
        response.writeHead(404).end();
      }
    });
  });
}

if (import.meta.main) {
  const firstTokenMs = Number(process.env.FIRST_TOKEN_MS ?? "150");
  const server = createFakeGemini({ firstTokenMs }).listen(Number(process.env.PORT ?? "8080"));
  process.once("SIGTERM", () => {
    server.close();
    server.closeAllConnections();
  });
}
