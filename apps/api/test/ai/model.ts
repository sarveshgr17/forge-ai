import { MockLanguageModelV4 } from "ai/test";

type DoStream = MockLanguageModelV4["doStream"];
export type ModelCall = Parameters<DoStream>[0];
type StreamOf<T> = T extends ReadableStream<infer Part> ? Part : never;
export type Part = StreamOf<Awaited<ReturnType<DoStream>>["stream"]>;

/** One call to the model. A generator can pause, to hold a turn open. */
export type Step = (call: ModelCall) => Iterable<Part> | AsyncIterable<Part>;

let nextId = 0;
const newId = (prefix: string) => `${prefix}-${String(++nextId)}`;

export function text(...deltas: string[]): Part[] {
  const id = newId("text");
  return [
    { type: "text-start", id },
    ...deltas.map((delta) => ({ type: "text-delta" as const, id, delta })),
    { type: "text-end", id },
  ];
}

/** What the model thinks before it answers, as a summary. */
export function reasoning(...deltas: string[]): Part[] {
  const id = newId("reasoning");
  return [
    { type: "reasoning-start", id },
    ...deltas.map((delta) => ({ type: "reasoning-delta" as const, id, delta })),
    { type: "reasoning-end", id },
  ];
}

export function toolCall(toolName: string, input: object): Part {
  return { type: "tool-call", toolCallId: newId("call"), toolName, input: JSON.stringify(input) };
}

export const write = (path: string, content: string) => toolCall("write_file", { path, content });

export interface StepUsage {
  input?: number;
  /** Includes `thinking`. */
  output?: number;
  thinking?: number;
}

type FinishReason = Extract<Part, { type: "finish" }>["finishReason"]["unified"];

export function finish(
  reason: FinishReason = "stop",
  { input = 100, output = 20, thinking = 0 }: StepUsage = {},
): Part {
  return {
    type: "finish",
    finishReason: { unified: reason, raw: undefined },
    usage: {
      inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: output, text: output - thinking, reasoning: thinking },
    },
  };
}

/** A step that calls tools, after which the loop goes on. */
export const callTools =
  (calls: Part[], usage?: StepUsage): Step =>
  () => [...calls, finish("tool-calls", usage)];

/** A step that only replies, which ends the turn. */
export const reply =
  (message = "Done.", usage?: StepUsage): Step =>
  () => [...text(message), finish("stop", usage)];

/** Plays one step per call. The last step repeats, so that a single one can serve many turns. */
export function scriptedModel(...steps: Step[]): MockLanguageModelV4 {
  let calls = 0;
  return new MockLanguageModelV4({
    modelId: "scripted",
    doStream: (call) => {
      const step = steps[Math.min(calls++, steps.length - 1)];
      if (!step) throw new Error("No steps were given");
      return Promise.resolve({ stream: ReadableStream.from(step(call)) });
    },
  });
}

/** The model was asked for something, but never answers. */
export const never = () => new Promise<never>(() => undefined);

/** A promise and the function that resolves it. */
export function gate() {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  return { opened: promise, open: () => { resolve(undefined); } };
}
