import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { LanguageModel } from "ai";

/** A model object. A bare model ID would be sent through Vercel's gateway. */
export type ChatModel = Exclude<LanguageModel, string>;

export interface AiConfig {
  /** Empty when there is none. */
  apiKey: string;
  model: string;
}

export function createChatModel({ apiKey, model }: AiConfig): ChatModel | undefined {
  return apiKey === "" ? undefined : createGoogleGenerativeAI({ apiKey })(model);
}
