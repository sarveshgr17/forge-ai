import type { z } from "zod";

interface Frame {
  event: string;
  data: string;
}

/** Finds the frames in text that arrives in pieces of any size. */
function createFrameParser(): (text: string) => Frame[] {
  let partial = ""; // the line that has not ended yet
  let endedInCr = false; // then a "\n" at the start of the next piece belongs to it
  let event = "";
  let data: string[] = [];

  return (piece) => {
    const text = endedInCr && piece.startsWith("\n") ? piece.slice(1) : piece;
    if (piece !== "") endedInCr = piece.endsWith("\r");
    // Only the new text is searched, so a large file in many pieces stays cheap.
    const [first = "", ...rest] = text.split(/\r\n|\n|\r/);
    const lines = [partial + first, ...rest];
    partial = lines.pop() ?? "";

    const frames: Frame[] = [];
    for (const line of lines) {
      if (line === "") {
        if (data.length > 0) frames.push({ event, data: data.join("\n") });
        event = "";
        data = [];
        continue;
      }
      const [, field, value = ""] = /^([^:]*)(?:: ?(.*))?$/s.exec(line) ?? [];
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
      // Anything else is a comment, such as the heartbeat, or a field that we do not use.
    }
    return frames;
  };
}

function parseFrame<Event>({ event, data }: Frame, schema: z.ZodType<Event>): Event | undefined {
  try {
    return schema.parse({ event, data: JSON.parse(data) as unknown });
  } catch (error) {
    // Perhaps from a newer server. What it said is also in what we load when the stream ends.
    console.warn(`Skipped a malformed "${event}" event`, error);
    return undefined;
  }
}

/**
 * The typed events of a `fetch` response. Not `EventSource`, which cannot send the access token.
 * Throws when the connection breaks; stopping early closes it.
 */
export async function* readEvents<Event>(
  body: ReadableStream<Uint8Array>,
  schema: z.ZodType<Event>,
): AsyncGenerator<Event, void, undefined> {
  const parse = createFrameParser();
  const decoder = new TextDecoder(); // keeps the bytes of a character that is not complete
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      for (const frame of parse(decoder.decode(value, { stream: true }))) {
        const event = parseFrame(frame, schema);
        if (event !== undefined) yield event;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined); // it had failed already
  }
}
