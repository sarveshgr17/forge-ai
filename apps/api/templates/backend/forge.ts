// Made by Forge.ai: the app's own database and sign-in. Do not edit, it is replaced on updates.
// Collections, and who may use them, are in forge.data.json.

const BASE = "/__forge/api";

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface Item<T> {
  id: string;
  data: T;
  /** Who added it. Null if they were not signed in. */
  ownerId: string | null;
  ownerName: string | null;
  isMine: boolean;
  createdAt: string;
  updatedAt: string;
}

/** `message` can be shown to the user. `code` is for example UNAUTHENTICATED or EMAIL_TAKEN. */
export class ForgeError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ForgeError";
    this.code = code;
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(BASE + path, {
      method,
      credentials: "same-origin",
      ...(body !== undefined && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
  } catch {
    throw new ForgeError("OFFLINE", "The connection failed. Try again.");
  }
  if (response.status === 204) return undefined as T;
  const isJson = response.headers.get("content-type")?.includes("json") ?? false;
  if (!isJson) {
    throw new ForgeError(
      "UNAVAILABLE",
      response.status >= 500 || response.status === 401
        ? "The database cannot be reached. Reload the page and try again."
        : "The database only works in the Forge.ai preview and in apps published with Forge.ai.",
    );
  }
  const answer = await response.json();
  if (!response.ok) {
    throw new ForgeError(answer.error?.code ?? "UNKNOWN", answer.error?.message ?? "Something went wrong.");
  }
  return answer as T;
}

export const auth = {
  /** Who is signed in, or null. */
  me: async (): Promise<User | null> => (await call<{ user: User | null }>("GET", "/auth/me")).user,
  /** Creates an account and signs in. Passwords need at least 10 characters. */
  signUp: async (input: { email: string; password: string; name?: string }): Promise<User> =>
    (await call<{ user: User }>("POST", "/auth/sign-up", input)).user,
  signIn: async (input: { email: string; password: string }): Promise<User> =>
    (await call<{ user: User }>("POST", "/auth/sign-in", input)).user,
  signOut: (): Promise<void> => call("POST", "/auth/sign-out"),
};

export function collection<T extends object>(name: string) {
  const path = `/data/${encodeURIComponent(name)}`;
  return {
    /** Newest first, at most 200. For the next page, pass the ID of the last one as `before`. */
    list: ({ before, limit }: { before?: string; limit?: number } = {}): Promise<Item<T>[]> => {
      const query = new URLSearchParams();
      if (before !== undefined) query.set("before", before);
      if (limit !== undefined) query.set("limit", String(limit));
      return call("GET", `${path}?${query}`);
    },
    add: (data: T): Promise<Item<T>> => call("POST", path, { data }),
    /** Changes only the fields that `changes` has. */
    update: (id: string, changes: Partial<T>): Promise<Item<T>> => call("PATCH", `${path}/${id}`, { data: changes }),
    remove: (id: string): Promise<void> => call("DELETE", `${path}/${id}`),
  };
}
