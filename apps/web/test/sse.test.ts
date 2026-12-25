import { type ChatEvent, chatEventSchema } from "@forge/shared";
import { describe, expect, it, vi } from "vitest";
import { readEvents } from "../src/lib/sse.ts";

const encode = (text: string) => new TextEncoder().encode(text);
const frame = ({ event, data }: ChatEvent) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function read(...chunks: (string | Uint8Array)[]): Promise<ChatEvent[]> {
  const bytes = chunks.map((chunk) => (typeof chunk === "string" ? encode(chunk) : chunk));
  return Array.fromAsync(readEvents(streamOf(bytes), chatEventSchema));
}

const EVENTS: ChatEvent[] = [
  { event: "message", data: { delta: "Grüße 👩‍🚀 漢字\n\nevent: fake" } },
  { event: "tool", data: { toolCallId: "1", name: "write_file", status: "started" } },
  { event: "file", data: { action: "write", path: "src/ü.ts", content: "// 🔥\r\n" } },
  { event: "error", data: { code: "INTERNAL", message: "Oops" } },
];
const BODY = `: open\n\n${EVENTS.map(frame).join(": ping\n\n")}`;

describe("readEvents", () => {
  it("reads frames and skips comments", async () => {
    expect(await read(BODY)).toEqual(EVENTS);
  });

  it("gives the same events however the bytes are cut in two", async () => {
    const bytes = encode(BODY);
    for (let cut = 0; cut <= bytes.length; cut++) {
      expect(await read(bytes.slice(0, cut), bytes.slice(cut)), `cut at ${String(cut)}`).toEqual(EVENTS);
    }
  });

  it("reads one byte at a time, through every multi-byte character", async () => {
    expect(await read(...Array.from(encode(BODY), (byte) => Uint8Array.of(byte)))).toEqual(EVENTS);
  });

  it.each(["\r\n", "\r"])("accepts %j as the line break, also when it is split", async (lineBreak) => {
    const body = frame({ event: "message", data: { delta: "a" } }).repeat(2).replaceAll("\n", lineBreak);
    const expected = Array(2).fill({ event: "message", data: { delta: "a" } });
    expect(await read(body)).toEqual(expected);
    expect(await read(...Array.from(body))).toEqual(expected);
  });

  it("joins several data lines", async () => {
    expect(await read('event: message\ndata: {"delta":\ndata: "a"}\n\n')).toEqual([
      { event: "message", data: { delta: "a" } },
    ]);
  });

  it("skips malformed and unknown frames, and reads on", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const good = frame({ event: "message", data: { delta: "a" } });
    const bad = "event: message\ndata: {oops\n\nevent: message\ndata: {}\n\nevent: later\ndata: {}\n\n";
    expect(await read(bad + good)).toEqual([{ event: "message", data: { delta: "a" } }]);
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it("drops a last frame that was cut off", async () => {
    expect(await read('event: message\ndata: {"delta":"a"}\n')).toEqual([]);
  });

  it("hands out each event as soon as it is complete", async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
    const events = readEvents(body, chatEventSchema);
    controller?.enqueue(encode(BODY.slice(0, BODY.indexOf(": ping"))));
    expect((await events.next()).value).toEqual(EVENTS[0]);
  });

  it("closes the connection when the reader stops early", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(encode(BODY)); },
      cancel,
    });
    for await (const event of readEvents(body, chatEventSchema)) {
      expect(event).toEqual(EVENTS[0]);
      break;
    }
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("throws when the connection breaks", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new TypeError("network error")); },
    });
    await expect(readEvents(body, chatEventSchema).next()).rejects.toThrow("network error");
  });
});
