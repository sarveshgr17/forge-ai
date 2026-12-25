import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, expect, type MockInstance, vi } from "vitest";

configure({ asyncUtilTimeout: 5000 }); // the default second is short for a busy machine
afterEach(cleanup);

// React only logs some real bugs, such as a ref that gets lost.
let errors: MockInstance<typeof console.error>;
beforeEach(() => { errors = vi.spyOn(console, "error"); });
afterEach(() => {
  const { calls } = errors.mock;
  errors.mockRestore();
  expect(calls).toEqual([]);
});

// What Radix and the chat need, and jsdom lacks.
if (typeof window !== "undefined") {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = vi.fn();
  globalThis.ResizeObserver = class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  };
}

// Monaco needs a real layout engine; the end-to-end test covers it.
vi.mock("../src/features/workspace/CodeEditor.tsx", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ path, value, isReadOnly, onChange }: {
      path: string;
      value: string;
      isReadOnly: boolean;
      onChange: (value: string) => void;
    }) =>
      createElement("textarea", {
        "aria-label": `Code of ${path}`,
        value,
        readOnly: isReadOnly,
        onChange: (event: { target: { value: string } }) => { onChange(event.target.value); },
      }),
  };
});
