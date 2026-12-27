import { useCallback, useEffect, useRef, useState } from "react";

/** The part of the Web Speech API that we use. TypeScript does not know it, and Firefox lacks it. */
interface Recognition {
  continuous: boolean;
  lang: string;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type RecognitionClass = new () => Recognition;

function recognitionClass(): RecognitionClass | undefined {
  const globals = window as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return globals.SpeechRecognition ?? globals.webkitSpeechRecognition;
}

export interface SpeechInput {
  isSupported: boolean;
  isListening: boolean;
  error: string | undefined;
  toggle: () => void;
}

/** Dictation. `onPhrase` gets each phrase once it is complete. */
export function useSpeechInput(onPhrase: (text: string) => void): SpeechInput {
  const [isListening, setIsListening] = useState(false);
  const [error, setError] = useState<string>();
  const running = useRef<Recognition>(undefined);
  const handler = useRef(onPhrase);
  useEffect(() => { handler.current = onPhrase; });
  useEffect(() => () => { running.current?.abort(); }, []);

  const toggle = useCallback(() => {
    if (running.current) {
      running.current.stop();
      return;
    }
    const Recognition = recognitionClass();
    if (!Recognition) return;
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.lang = navigator.language;
    recognition.onresult = ({ resultIndex, results }) => {
      for (const [best] of Array.from(results).slice(resultIndex).map((result) => Array.from(result))) {
        if (best) handler.current(best.transcript.trim());
      }
    };
    recognition.onerror = ({ error: code }) => {
      if (code === "no-speech" || code === "aborted") return;
      setError(code === "not-allowed" ? "Microphone access was blocked." : "Voice input failed.");
    };
    recognition.onend = () => {
      running.current = undefined;
      setIsListening(false);
    };
    setError(undefined);
    running.current = recognition;
    recognition.start();
    setIsListening(true);
  }, []);

  return { isSupported: recognitionClass() !== undefined, isListening, error, toggle };
}
