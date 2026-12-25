import * as monaco from "monaco-editor/editor/editor.api.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import "monaco-editor/features/register.all.js";
import "monaco-editor/languages/definitions/css/register.js";
import "monaco-editor/languages/definitions/html/register.js";
import "monaco-editor/languages/definitions/javascript/register.js";
import "monaco-editor/languages/definitions/markdown/register.js";
import "monaco-editor/languages/definitions/typescript/register.js";
import "monaco-editor/languages/definitions/xml/register.js";
import "monaco-editor/languages/definitions/yaml/register.js";
import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";

// Not all of Monaco: its TypeScript service alone is 12 MB, and without the project's packages
// it could not check much.
globalThis.MonacoEnvironment = { getWorker: () => new EditorWorker() };

// Without its own language service, JSON has no highlighting. That of JavaScript fits.
monaco.languages.register({ id: "javascript", extensions: [".json"] });

monaco.editor.defineTheme("forge", {
  base: "vs",
  inherit: true,
  rules: [],
  colors: {
    "editor.background": "#ffffff",
    "editor.foreground": "#101b2d",
    "editorLineNumber.foreground": "#93a1b8",
    "editor.selectionBackground": "#d9e8fe",
  },
});

/** Monaco, controlled like an input. */
export default function CodeEditor({
  path,
  value,
  isReadOnly,
  onChange,
}: {
  path: string;
  value: string;
  isReadOnly: boolean;
  onChange: (value: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(undefined);
  /** True while we put text in ourselves, which is not an edit of the user's. */
  const isSetting = useRef(false);
  const handler = useRef(onChange);
  useEffect(() => { handler.current = onChange; });

  useEffect(() => {
    if (!container.current) return;
    const created = monaco.editor.create(container.current, {
      model: null,
      theme: "forge",
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 13,
      scrollBeyondLastLine: false,
      fixedOverflowWidgets: true,
    });
    created.onDidChangeModelContent(() => {
      if (isSetting.current) return;
      // At once, as React does for its own inputs. Otherwise Ctrl+S right after a key could come
      // before the edit is known, and save nothing.
      flushSync(() => { handler.current(created.getValue()); });
    });
    editor.current = created;
    return () => { created.dispose(); };
  }, []);

  useEffect(() => {
    // The language follows from the file's extension.
    const model = monaco.editor.createModel("", undefined, monaco.Uri.file(path));
    editor.current?.setModel(model);
    return () => { model.dispose(); };
  }, [path]);

  useEffect(() => {
    const model = editor.current?.getModel();
    if (!model || model.getValue() === value) return;
    isSetting.current = true;
    model.setValue(value);
    isSetting.current = false;
  }, [path, value]);

  useEffect(() => {
    editor.current?.updateOptions({ readOnly: isReadOnly, ariaLabel: `Code of ${path}` });
  }, [path, isReadOnly]);

  return <div ref={container} className="h-full" />;
}
