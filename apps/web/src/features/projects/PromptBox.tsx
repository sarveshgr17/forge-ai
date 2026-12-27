import { ArrowUp, ChevronDown, LoaderCircle, Mic, Plus } from "lucide-react";
import { type KeyboardEvent, type RefObject, useState } from "react";
import { Link } from "react-router";
import { BRAND } from "../../brand/brand.ts";
import { Button } from "../../components/ui/Button.tsx";
import {
  Dropdown,
  DropdownContent,
  DropdownRadioGroup,
  DropdownRadioItem,
  DropdownTrigger,
} from "../../components/ui/Dropdown.tsx";
import { Tip } from "../../components/ui/Tip.tsx";
import { cn } from "../../lib/cn.ts";
import { useAutoHeight } from "../../lib/useAutoHeight.ts";
import { type SpeechInput, useSpeechInput } from "../../lib/useSpeechInput.ts";
import { useTypewriter } from "../../lib/useTypewriter.ts";
import { isPrompt, MAX_PROMPT } from "./prompt.ts";
import { type Think, ThinkToggle } from "./ThinkToggle.tsx";

const MODES = [
  { value: "build", label: "Build", hint: "Make changes directly" },
  { value: "chat", label: "Chat", hint: "Coming soon" },
  { value: "plan", label: "Plan", hint: "Coming soon" },
];
const NONE: readonly string[] = [];

function ModeMenu() {
  return (
    <Dropdown>
      <DropdownTrigger asChild>
        <Button look="quiet" size="sm" className="gap-1 px-2.5 text-sm font-normal">
          Build<ChevronDown className="size-3.5 text-fg-4" />
        </Button>
      </DropdownTrigger>
      <DropdownContent align="end" className="w-60">
        <DropdownRadioGroup value="build">
          {MODES.map(({ value, label, hint }) => (
            <DropdownRadioItem key={value} value={value} disabled={value !== "build"} className="items-start">
              <span className="flex flex-col">{label}<span className="text-xs text-fg-4">{hint}</span></span>
            </DropdownRadioItem>
          ))}
        </DropdownRadioGroup>
      </DropdownContent>
    </Dropdown>
  );
}

/** Only for browsers that can listen. */
export function DictateButton({ speech: { isSupported, isListening, toggle } }: { speech: SpeechInput }) {
  if (!isSupported) return null;
  const label = isListening ? "Stop dictation" : "Dictate";
  return (
    <Tip label={label}>
      <Button
        look="quiet"
        size="icon"
        aria-label={label}
        onClick={toggle}
        className={cn(isListening && "animate-pulse bg-danger/10 text-danger-fg hover:bg-danger/15 hover:text-danger-fg")}
      >
        <Mic className="size-4" />
      </Button>
    </Tip>
  );
}

export const TooLong = ({ text }: { text: string }) =>
  text.length <= MAX_PROMPT ? null : (
    <span className="text-xs text-danger-fg">
      {text.length.toLocaleString("en")} of {MAX_PROMPT.toLocaleString("en")} characters
    </span>
  );

/** Enter sends, Shift+Enter starts a new line. */
export const onEnter = (send: () => void) => (event: KeyboardEvent) => {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
  event.preventDefault();
  send();
};

/** The large field in which a new app is described. */
export function PromptBox({
  value,
  onChange,
  onSubmit,
  inputRef,
  label = "Describe what you want to build",
  placeholder = `Ask ${BRAND} to create a web app that…`,
  suggestions = NONE,
  isBusy = false,
  think,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  inputRef: RefObject<HTMLTextAreaElement>;
  label?: string;
  placeholder?: string;
  /** Typed out one after the other while the field is empty. */
  suggestions?: readonly string[];
  isBusy?: boolean;
  /** Only for those who are signed in, as it depends on their plan. */
  think?: Think;
}) {
  const [hasFocus, setHasFocus] = useState(false);
  const isIdle = suggestions.length > 0 && !hasFocus && value === "";
  const suggestion = useTypewriter(suggestions, isIdle);
  const speech = useSpeechInput((phrase) => { onChange(value === "" ? phrase : `${value} ${phrase}`); });
  useAutoHeight(inputRef, value);
  const canSend = isPrompt(value) && !isBusy;
  const submit = () => { if (canSend) onSubmit(); };

  return (
    <form
      className="w-full rounded-prompt bg-surface p-3 text-left shadow-prompt ring-1 ring-line/60 transition-shadow focus-within:ring-2 focus-within:ring-accent/30"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <textarea
        ref={inputRef}
        rows={1}
        value={value}
        aria-label={label}
        placeholder={isIdle ? suggestion : placeholder}
        onChange={(event) => { onChange(event.target.value); }}
        onFocus={() => { setHasFocus(true); }}
        onBlur={() => { setHasFocus(false); }}
        onKeyDown={onEnter(submit)}
        className="block max-h-[35svh] min-h-10 w-full resize-none bg-transparent px-2 pt-1.5 text-base leading-6 text-fg outline-none placeholder:text-fg-4"
      />
      <div className="mt-1 flex flex-wrap items-center gap-1">
        <Tip label="Start from a template">
          <Link
            to="/templates"
            aria-label="Start from a template"
            className="grid size-8 place-items-center rounded-full border border-line bg-surface/80 text-fg-2 shadow-surface transition-colors hover:bg-well hover:text-fg"
          >
            <Plus className="size-4" />
          </Link>
        </Tip>
        {think && <ThinkToggle think={think} />}
        <div className="ml-auto flex items-center gap-1">
          <TooLong text={value} />
          <ModeMenu />
          <DictateButton speech={speech} />
          <Button type="submit" look="primary" size="icon" aria-label="Send" disabled={!canSend}>
            {isBusy ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowUp className="size-[17px]" strokeWidth={2.4} />}
          </Button>
        </div>
      </div>
      {speech.error !== undefined && <p role="alert" className="px-2 pt-2 text-xs text-danger-fg">{speech.error}</p>}
    </form>
  );
}
