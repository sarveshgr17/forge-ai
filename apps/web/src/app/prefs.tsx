import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";

export interface Prefs {
  /** Project IDs, the newest first. */
  pinned: readonly string[];
  viewed: readonly string[];
  isSidebarCollapsed: boolean;
  isProjectList: boolean;
  chatWidth: number;
}

const DEFAULTS: Prefs = { pinned: [], viewed: [], isSidebarCollapsed: false, isProjectList: false, chatWidth: 420 };

interface PrefsState {
  prefs: Prefs;
  update: (change: (prefs: Prefs) => Partial<Prefs>) => void;
}

const PrefsContext = createContext<PrefsState | undefined>(undefined);

/** How a user has arranged the app. In memory only, because we store nothing in the browser (D88). */
export function PrefsProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState(DEFAULTS);
  const update = useCallback<PrefsState["update"]>((change) => {
    setPrefs((before) => ({ ...before, ...change(before) }));
  }, []);
  return <PrefsContext.Provider value={useMemo(() => ({ prefs, update }), [prefs, update])}>{children}</PrefsContext.Provider>;
}

export function usePrefs(): PrefsState {
  const state = useContext(PrefsContext);
  if (!state) throw new Error("This page is not behind the sign-in");
  return state;
}

export function usePin(projectId: string): { isPinned: boolean; togglePin: () => void } {
  const { prefs, update } = usePrefs();
  const isPinned = prefs.pinned.includes(projectId);
  const togglePin = () => {
    update(({ pinned }) => ({
      pinned: isPinned ? pinned.filter((id) => id !== projectId) : [projectId, ...pinned],
    }));
  };
  return { isPinned, togglePin };
}
