import { type Preferences, type SavedPreferences, savedPreferencesSchema } from "@forge/shared";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ignore } from "../lib/http.ts";
import { keys } from "../lib/query-keys.ts";
import { useApi } from "./services.ts";
import { ThemeContext, useTheme } from "./theme.tsx";

/** `theme` is not here but in `useTheme`, because it also works for visitors. */
export type Prefs = Omit<Preferences, "theme">;
type Change = (prefs: Prefs) => Partial<Preferences>;

const DEFAULTS: Prefs = { pinned: [], viewed: [], isSidebarCollapsed: false, isProjectList: false, chatWidth: 420 };
const URL = "/api/auth/account/preferences";
/** Dragging changes the width many times a second. */
const SAVE_AFTER_MS = 800;

interface PrefsState {
  prefs: Prefs;
  update: (change: Change) => void;
}

const PrefsContext = createContext<PrefsState | undefined>(undefined);

const within = ({ pinned, viewed, ...rest }: Partial<Preferences>): Partial<Preferences> => ({
  ...rest,
  ...(pinned && { pinned: pinned.slice(0, 200) }),
  ...(viewed && { viewed: viewed.slice(0, 50) }),
});

/**
 * How a user has arranged the app, which the server keeps (D105). What is changed before it has
 * loaded is applied to what comes.
 */
export function PrefsProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { theme, resolved, setTheme: showTheme } = useTheme();
  const [prefs, setPrefs] = useState(DEFAULTS);
  const latest = useRef(DEFAULTS);
  const early = useRef<Change[] | undefined>([]);
  const unsaved = useRef<SavedPreferences>({});
  const timer = useRef<number>(undefined);

  const save = useCallback(() => {
    window.clearTimeout(timer.current);
    const body = unsaved.current;
    if (Object.keys(body).length === 0) return;
    unsaved.current = {};
    api.request(URL, { method: "PATCH", body }).catch(ignore); // it still holds until a reload
  }, [api]);

  const apply = useCallback((change: Change) => {
    const changed = within(change(latest.current));
    delete changed.theme;
    latest.current = { ...latest.current, ...changed };
    setPrefs(latest.current);
  }, []);

  const store = useCallback((change: Partial<Preferences>) => {
    unsaved.current = { ...unsaved.current, ...within(change) };
    window.clearTimeout(timer.current);
    // eslint-disable-next-line no-restricted-properties -- this waits for the user to finish, it does not poll
    timer.current = window.setTimeout(save, SAVE_AFTER_MS);
  }, [save]);

  const update = useCallback((change: Change) => {
    if (early.current) early.current.push(change);
    else store(change(latest.current));
    apply(change);
  }, [apply, store]);

  useEffect(() => {
    let isCurrent = true;
    const load = async () => {
      const { theme: savedTheme, ...saved } = await queryClient.query({
        queryKey: keys.preferences,
        queryFn: () => api.json(URL, savedPreferencesSchema),
      });
      if (!isCurrent) return;
      const changes = early.current ?? [];
      early.current = undefined;
      const hasNewTheme = changes.some((change) => change(latest.current).theme !== undefined);
      if (savedTheme && !hasNewTheme) showTheme(savedTheme);
      latest.current = {
        pinned: saved.pinned ?? DEFAULTS.pinned,
        viewed: saved.viewed ?? DEFAULTS.viewed,
        isSidebarCollapsed: saved.isSidebarCollapsed ?? DEFAULTS.isSidebarCollapsed,
        isProjectList: saved.isProjectList ?? DEFAULTS.isProjectList,
        chatWidth: saved.chatWidth ?? DEFAULTS.chatWidth,
      };
      setPrefs(latest.current);
      for (const change of changes) update(change);
    };
    load().catch(ignore); // then changes last until a reload, and overwrite nothing
    return () => { isCurrent = false; };
  }, [api, queryClient, showTheme, update]);

  useEffect(() => {
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [save]);

  const themeState = useMemo(() => ({
    theme,
    resolved,
    setTheme: (next: typeof theme) => {
      showTheme(next);
      update(() => ({ theme: next }));
    },
  }), [theme, resolved, showTheme, update]);
  return (
    <ThemeContext.Provider value={themeState}>
      <PrefsContext.Provider value={useMemo(() => ({ prefs, update }), [prefs, update])}>{children}</PrefsContext.Provider>
    </ThemeContext.Provider>
  );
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
