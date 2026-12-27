import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { LanguageModel } from "ai";

/** A model object. A bare model ID would be sent through Vercel's gateway. */
export type ChatModel = Exclude<LanguageModel, string>;

/** Asks for summaries of what the model thinks. How much it thinks stays up to the model. */
export const PROVIDER_OPTIONS = { google: { thinkingConfig: { includeThoughts: true } } };

export interface AiConfig {
  /** Empty when there is none. */
  apiKey: string;
  model: string;
  /** Empty for Google itself. */
  baseUrl: string;
}

export function createChatModel({ apiKey, model, baseUrl }: AiConfig): ChatModel | undefined {
  if (apiKey === "") return undefined;
  return createGoogleGenerativeAI({ apiKey, ...(baseUrl !== "" && { baseURL: baseUrl }) })(model);
}
