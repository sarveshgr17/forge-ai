import { type AuthResponse, authResponseSchema, type LoginInput, type SignupInput } from "@forge/shared";
import { z } from "zod";
import { type Fetch, jsonBody, messageOf, send, toError } from "./http.ts";

export type Session = AuthResponse;

export type AuthState =
  | { status: "loading" }
  | { status: "unreachable"; message: string } // the first refresh failed, so we do not know
  | { status: "signed-out" }
  | { status: "signed-in"; session: Session };

const messageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session"), session: authResponseSchema }),
  z.object({ type: z.literal("signed-out") }),
]);

/** A hanging request must not keep the other tabs waiting for the lock. */
const TIMEOUT_MS = 30_000;

export interface Auth {
  getState: () => AuthState;
  subscribe: (listener: () => void) => () => void;
  /**
   * Gets a new access token, unless there is one that is not `stale`. Undefined when signed out.
   * Rejects when the server cannot be asked; the session is then kept.
   */
  refresh: (stale?: string) => Promise<Session | undefined>;
  login: (input: LoginInput) => Promise<void>;
  signup: (input: SignupInput) => Promise<void>;
  logout: () => Promise<void>;
  /** For what works without signing in, such as links from emails. */
  post: (path: "forgot-password" | "reset-password" | "verify-email", body: object) => Promise<void>;
  close: () => void;
}

/**
 * The session. The access token lives only in this closure and, by message, in the user's other
 * tabs; it is never stored.
 *
 * The API treats a refresh token that is used twice as stolen and ends the session (D19). All
 * tabs share one refresh cookie, so whatever changes the cookie holds a Web Lock that they share.
 */
export function createAuth({
  fetch = globalThis.fetch.bind(globalThis),
  name = "forge-auth",
  ...options
}: { fetch?: Fetch; name?: string; locks?: LockManager | undefined } = {}): Auth {
  // Only pages without https lack locks, and there the Secure refresh cookie does not work either.
  const locks: LockManager | undefined =
    "locks" in options ? options.locks : (globalThis.navigator as Partial<Navigator>).locks;
  const channel = new BroadcastChannel(name);
  const listeners = new Set<() => void>();
  let state: AuthState = { status: "loading" };
  let refreshing: Promise<Session | undefined> | undefined;

  const setState = (next: AuthState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const currentSession = () => (state.status === "signed-in" ? state.session : undefined);

  const signIn = (session: Session) => {
    setState({ status: "signed-in", session });
    channel.postMessage({ type: "session", session });
  };
  const signOut = () => {
    setState({ status: "signed-out" });
    channel.postMessage({ type: "signed-out" });
  };
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    const message = messageSchema.safeParse(data);
    if (!message.success) return;
    setState(
      message.data.type === "session"
        ? { status: "signed-in", session: message.data.session }
        : { status: "signed-out" },
    );
  };

  const exclusively = async <T>(change: () => Promise<T>): Promise<T> =>
    locks ? await locks.request(name, change) : await change();

  const post = (path: string, body?: object) =>
    send(fetch, `/api/auth/${path}`, {
      method: "POST",
      // The answer brings the next cookie, so it must arrive even if the page is closed.
      keepalive: true,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(body && jsonBody(body)),
    });

  const enter = (path: "login" | "signup", body: object) =>
    exclusively(async () => {
      const response = await post(path, body);
      if (!response.ok) throw await toError(response);
      signIn(authResponseSchema.parse(await response.json()));
    });

  async function refreshNow(stale: string | undefined): Promise<Session | undefined> {
    // Another tab may have done it while this one waited for the lock.
    const session = currentSession();
    if (session && session.accessToken !== stale) return session;
    try {
      const response = await post("refresh");
      if (response.status === 401) {
        signOut();
        return undefined;
      }
      if (!response.ok) throw await toError(response);
      signIn(authResponseSchema.parse(await response.json()));
      return currentSession();
    } catch (error) {
      if (!session) setState({ status: "unreachable", message: messageOf(error) });
      throw error;
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh(stale) {
      const session = currentSession();
      if (session && session.accessToken !== stale) return Promise.resolve(session);
      refreshing ??= exclusively(() => refreshNow(stale)).finally(() => { refreshing = undefined; });
      return refreshing;
    },
    login: (input) => enter("login", input),
    signup: (input) => enter("signup", input),
    logout: () =>
      exclusively(async () => {
        const response = await post("logout");
        if (!response.ok) throw await toError(response);
        signOut();
      }),
    async post(path, body) {
      const response = await post(path, body);
      if (!response.ok) throw await toError(response);
    },
    close: () => { channel.close(); },
  };
}
