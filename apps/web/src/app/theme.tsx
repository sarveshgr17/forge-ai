import { createContext, type ReactNode, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";

export type Theme = "light" | "dark" | "system";

interface ThemeState {
  /** What the user chose. Like everything that is not on the server, it lasts until a reload (D88). */
  theme: Theme;
  resolved: "light" | "dark";
  setTheme: (theme: Theme) => void;
}

const ThemeContext = createContext<ThemeState | undefined>(undefined);

const darkMode = () => window.matchMedia("(prefers-color-scheme: dark)");
function subscribe(listener: () => void) {
  const query = darkMode();
  query.addEventListener("change", listener);
  return () => { query.removeEventListener("change", listener); };
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>("system");
  const isSystemDark = useSyncExternalStore(subscribe, () => darkMode().matches);
  const resolved = theme === "system" ? (isSystemDark ? "dark" : "light") : theme;
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", resolved === "dark");
  }, [resolved]);
  const value = useMemo(() => ({ theme, resolved, setTheme }) as const, [theme, resolved]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeState {
  const state = useContext(ThemeContext);
  if (!state) throw new Error("There is no <ThemeProvider> above this component");
  return state;
}
