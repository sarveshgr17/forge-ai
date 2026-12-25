import type { StepResult, TextStreamPart } from "ai";
import type { TokenUsage } from "../billing/quota.ts";
import type { ChatTools } from "./tools.ts";

/** The most a step may generate, thinking included. Reserved in full before each step. */
export const MAX_OUTPUT_TOKENS = 32_768;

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
  let step: { output: string[]; streamedCalls: Set<string> } | undefined;

  const outputEstimate = () => estimateTokens(step?.output.join("") ?? "");

  return {
    startStep() {
      step = { output: [], streamedCalls: new Set() };
    },

    onPart(part) {
      if (!step) return;
      if (part.type === "text-delta" || part.type === "reasoning-delta") {
        step.output.push(part.text);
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

      const output = outputTokens ?? outputEstimate();
      const thinking = Math.min(outputTokenDetails.reasoningTokens ?? 0, output);
      promptTokens = inputTokens ?? promptTokens;
      used.promptTokens += promptTokens;
      used.completionTokens += output - thinking;
      used.thinkingTokens += thinking;
      used.isEstimated ||= !isReported;
      step = undefined;
      // The next prompt is this one plus the reply and the results of its tools.
      promptTokens += estimateTokens(JSON.stringify(response.messages));
    },

    tokensWithNextStep: () =>
      used.promptTokens + used.completionTokens + used.thinkingTokens + promptTokens + MAX_OUTPUT_TOKENS,

    total(wasCut) {
      if (!step || (!wasCut && step.output.length === 0)) return { ...used };
      return {
        ...used,
        promptTokens: used.promptTokens + promptTokens,
        completionTokens: used.completionTokens + outputEstimate(),
        isEstimated: true,
      };
    },
  };
}
