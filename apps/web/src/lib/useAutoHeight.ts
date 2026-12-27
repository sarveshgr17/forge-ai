import { type RefObject, useLayoutEffect } from "react";

function fit(field: HTMLTextAreaElement): void {
  field.style.height = "auto";
  field.style.height = `${String(field.scrollHeight)}px`;
}

/** Makes a text field as high as its text. A limit is up to its `max-height`. */
export function useAutoHeight(field: RefObject<HTMLTextAreaElement>, text: string): void {
  useLayoutEffect(() => {
    if (field.current) fit(field.current);
  }, [field, text]);
}
