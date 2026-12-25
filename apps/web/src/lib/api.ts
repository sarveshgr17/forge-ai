import { DomainError } from "@forge/shared";
import type { z } from "zod";
import type { Auth, Session } from "./auth.ts";
import { type Fetch, jsonBody, send, toError } from "./http.ts";
import { readEvents } from "./sse.ts";

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: object;
  signal?: AbortSignal;
}

export interface Api {
  /** Rejects with a DomainError unless the answer is a success. */
  request: (path: string, options?: RequestOptions) => Promise<Response>;
  json: <T>(path: string, schema: z.ZodType<T>, options?: RequestOptions) => Promise<T>;
  /** Resolves once the server has accepted the request. The events then follow. */
  stream: <T>(
    path: string,
    schema: z.ZodType<T>,
    options?: RequestOptions,
  ) => Promise<AsyncGenerator<T, void, undefined>>;
}

const signedOut = () => new DomainError("UNAUTHENTICATED", "Sign in again");

/** Requests as the signed-in user. An expired access token is replaced, and the request repeated. */
export function createApi(
  auth: Auth,
  fetch: Fetch = globalThis.fetch.bind(globalThis),
): Api {
  const sendAs = (
    { accessToken }: Session,
    path: string,
    { method = "GET", body, signal }: RequestOptions,
  ) => {
    const { headers, ...rest } = body ? jsonBody(body) : {};
    return send(fetch, path, {
      method,
      headers: { ...headers, authorization: `Bearer ${accessToken}` },
      ...rest,
      ...(signal && { signal }),
    });
  };

  const request: Api["request"] = async (path, options = {}) => {
    const session = await auth.refresh();
    if (!session) throw signedOut();
    let response = await sendAs(session, path, options);
    if (response.status === 401) {
      const next = await auth.refresh(session.accessToken);
      // In another tab, somebody else may have signed in.
      if (next?.user.id !== session.user.id) throw signedOut();
      response = await sendAs(next, path, options);
    }
    if (!response.ok) throw await toError(response);
    return response;
  };

  return {
    request,
    json: async (path, schema, options) => schema.parse(await (await request(path, options)).json()),
    async stream(path, schema, options) {
      const { body } = await request(path, options);
      if (!body) throw new DomainError("SERVICE_UNAVAILABLE", "The server sent no answer");
      return readEvents(body, schema);
    },
  };
}
