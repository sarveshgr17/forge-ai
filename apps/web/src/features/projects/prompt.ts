import { chatRequestSchema } from "@forge/shared";
import { useNavigate } from "react-router";
import { useAuthState } from "../../app/services.ts";

export const MAX_PROMPT = 8000;
const MAX_NAME = 40;

export const isPrompt = (text: string): boolean =>
  text.trim() !== "" && chatRequestSchema.safeParse({ message: text }).success;

/** The first words of what the user wants, as the name of a new project. */
export function nameFromPrompt(prompt: string): string {
  const line = prompt.replace(/[\s\p{Cc}]+/gu, " ").trim();
  const chars = Array.from(line); // whole characters, so that no emoji is cut in half
  if (chars.length <= MAX_NAME) return line === "" ? "New project" : line;
  const cut = chars.slice(0, MAX_NAME).join("");
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > 15 ? cut.slice(0, lastSpace) : cut}…`;
}

/** What one page hands to the next in the router's state. */
export interface PromptState {
  prompt?: string;
  /** Whether it is to think. */
  think?: boolean;
}

/**
 * Builds what somebody typed on a public page. The dashboard does so; visitors sign up first. The
 * prompt travels in the router's state, so it is not stored anywhere.
 */
export function useStartFromPrompt(): (prompt: string) => void {
  const { status } = useAuthState();
  const navigate = useNavigate();
  return (prompt) => {
    const state = status === "signed-in" ? { prompt } : { prompt, from: "/dashboard" };
    void navigate(status === "signed-in" ? "/dashboard" : "/signup", { state });
  };
}
