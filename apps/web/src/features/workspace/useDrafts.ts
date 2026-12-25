import { useCallback, useState } from "react";

export interface Draft {
  text: string;
  /** The content that the edit started from. Null if there was no such file. */
  baseSha: string | null;
}

export interface Drafts {
  byPath: Readonly<Record<string, Draft>>;
  /** Undefined discards the draft. */
  set: (path: string, draft: Draft | undefined) => void;
  /** After `text` was saved as `sha`. What was typed since stays, as an edit of that. */
  settle: (path: string, text: string, sha: string | undefined) => void;
}

type ByPath = Drafts["byPath"];

const without = (drafts: ByPath, path: string): ByPath =>
  Object.fromEntries(Object.entries(drafts).filter(([other]) => other !== path));

/** Unsaved edits, which survive switching between files. */
export function useDrafts(): Drafts {
  const [byPath, setByPath] = useState<ByPath>({});
  const set = useCallback<Drafts["set"]>((path, draft) => {
    setByPath((drafts) => (draft ? { ...drafts, [path]: draft } : without(drafts, path)));
  }, []);
  const settle = useCallback<Drafts["settle"]>((path, text, sha) => {
    setByPath((drafts) => {
      const draft = drafts[path];
      if (!draft) return drafts;
      if (draft.text === text) return without(drafts, path);
      return sha === undefined ? drafts : { ...drafts, [path]: { ...draft, baseSha: sha } };
    });
  }, []);
  return { byPath, set, settle };
}
