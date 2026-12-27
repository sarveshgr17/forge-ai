import { DomainError, type User } from "@forge/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Toaster } from "../components/ui/Toaster.tsx";
import type { Api } from "../lib/api.ts";
import type { Auth } from "../lib/auth.ts";
import { ignore } from "../lib/http.ts";
import { PrefsProvider } from "./prefs.tsx";
import { ServicesContext, UserContext } from "./services.ts";
import { ThemeProvider } from "./theme.tsx";

export function Providers({ auth, api, children }: { auth: Auth; api: Api; children: ReactNode }) {
  useEffect(() => {
    auth.refresh().catch(ignore); // the state says so
  }, [auth]);
  return (
    <ServicesContext.Provider value={useMemo(() => ({ auth, api }), [auth, api])}>
      <ThemeProvider>
        {children}
        <Toaster />
      </ThemeProvider>
    </ServicesContext.Provider>
  );
}

/** What the server refused, it would refuse again. */
const isWorthRetrying = (failures: number, error: unknown) =>
  failures < 2 && !(error instanceof DomainError && error.status < 500);

/** Render it with the user's ID as its key, so that nobody sees what another user had loaded. */
export function UserProvider({ user, children }: { user: User; children: ReactNode }) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: isWorthRetrying } } }),
  );
  return (
    <UserContext.Provider value={user}>
      <QueryClientProvider client={queryClient}>
        <PrefsProvider>{children}</PrefsProvider>
      </QueryClientProvider>
    </UserContext.Provider>
  );
}
