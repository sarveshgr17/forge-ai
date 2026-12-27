import type { StepResult, TextStreamPart } from "ai";
import type { TokenUsage } from "../billing/quota.ts";
import type { ChatTools } from "./tools.ts";

/** The most a step may generate, thinking included. Reserved in full before each step. */
export const MAX_OUTPUT_TOKENS = 32_768;

/** The most that a turn that thinks may use, with everything that its next step could need. */
export const MAX_THINK_TOKENS = 300_000;

const BYTES_PER_TOKEN = 3; // code is nearer 4, so estimates err on the high side
/** What the tool definitions add to every prompt. */
const TOOLS_TOKENS = 500;

export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text) / BYTES_PER_TOKEN);
}

/** Counts what a turn uses: finished steps as the provider reports them, the rest estimated. */
export interface Meter {
  startStep: () => void;
  onPart: (part: TextStreamPart<ChatTools>) => void;
  endStep: (step: StepResult<ChatTools>) => void;
  /** Counts a step that we ended and that starts over. */
  cutStep: () => void;
  /** Text of ours that the next prompt has in addition. */
  addPrompt: (text: string) => void;
  /** What the turn needs in total if it takes one more step. */
  tokensWithNextStep: () => number;
  /**
   * An unfinished step counts if it had produced something, or if `wasCut`: a call that we end
   * is billed by the provider, but one that it refused is not.
   */
  total: (wasCut: boolean) => TokenUsage;
}

export function createMeter(firstPrompt: string): Meter {
  const used = { promptTokens: 0, completionTokens: 0, thinkingTokens: 0, isEstimated: false };
  let promptTokens = estimateTokens(firstPrompt) + TOOLS_TOKENS;
  let step: { output: string[]; thinking: string[]; streamedCalls: Set<string> } | undefined;

  const outputEstimate = () => estimateTokens(step?.output.join("") ?? "");
  /** Too low, because the provider shows a summary and bills all of it. */
  const thinkingEstimate = () => estimateTokens(step?.thinking.join("") ?? "");

  const total = (wasCut: boolean) => {
    if (!step || (!wasCut && step.output.length === 0 && step.thinking.length === 0)) return { ...used };
    return {
      ...used,
      promptTokens: used.promptTokens + promptTokens,
      completionTokens: used.completionTokens + outputEstimate(),
      thinkingTokens: used.thinkingTokens + thinkingEstimate(),
      isEstimated: true,
    };
  };

  return {
    startStep() {
      step = { output: [], thinking: [], streamedCalls: new Set() };
    },

    onPart(part) {
      if (!step) return;
      if (part.type === "text-delta") {
        step.output.push(part.text);
      } else if (part.type === "reasoning-delta") {
        step.thinking.push(part.text);
      } else if (part.type === "tool-input-delta") {
        step.streamedCalls.add(part.id);
        step.output.push(part.delta);
      } else if (part.type === "tool-call" && !step.streamedCalls.has(part.toolCallId)) {
        step.output.push(JSON.stringify(part.input));
      }
    },

    endStep({ usage, finishReason, response }) {
      const { inputTokens, outputTokens, outputTokenDetails } = usage;
      const isReported = inputTokens !== undefined && outputTokens !== undefined;
      if (!isReported && finishReason === "error") return; // it stays unfinished

      const reported = outputTokenDetails.reasoningTokens ?? 0;
      // Without a total the details are not to be trusted either: a 0 can mean "not known".
      const reasoningTokens = outputTokens === undefined ? Math.max(reported, thinkingEstimate()) : reported;
      const output = outputTokens ?? outputEstimate() + reasoningTokens;
      const thinking = Math.min(reasoningTokens, output);
      promptTokens = inputTokens ?? promptTokens;
      used.promptTokens += promptTokens;
      used.completionTokens += output - thinking;
      used.thinkingTokens += thinking;
      used.isEstimated ||= !isReported;
      step = undefined;
      // The next prompt is this one plus the reply and the results of its tools.
      promptTokens += estimateTokens(JSON.stringify(response.messages));
    },

    cutStep() {
      Object.assign(used, total(true));
      step = undefined;
    },

    addPrompt(text) {
      promptTokens += estimateTokens(text);
    },

    tokensWithNextStep: () =>
      used.promptTokens + used.completionTokens + used.thinkingTokens + promptTokens + MAX_OUTPUT_TOKENS,

    total,
  };
}
