import type { User } from "@forge/shared";
import { createContext, useContext, useSyncExternalStore } from "react";
import type { Api } from "../lib/api.ts";
import type { Auth, AuthState } from "../lib/auth.ts";

export const ServicesContext = createContext<{ auth: Auth; api: Api } | undefined>(undefined);
export const UserContext = createContext<User | undefined>(undefined);

function useServices() {
  const services = useContext(ServicesContext);
  if (!services) throw new Error("There is no <Providers> above this component");
  return services;
}

export const useApi = (): Api => useServices().api;
export const useAuth = (): Auth => useServices().auth;

export function useAuthState(): AuthState {
  const { subscribe, getState } = useAuth();
  return useSyncExternalStore(subscribe, getState);
}

/** The signed-in user. Only for pages that need one. */
export function useUser(): User {
  const user = useContext(UserContext);
  if (!user) throw new Error("This page is not behind the sign-in");
  return user;
}
