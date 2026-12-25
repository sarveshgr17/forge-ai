import { DomainError, errorResponseSchema } from "@forge/shared";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The error that a failed answer stands for. */
export async function toError(response: Response): Promise<DomainError> {
  const body: unknown = await response.json().catch(() => undefined);
  const { data } = errorResponseSchema.safeParse(body);
  if (data) return new DomainError(data.error.code, data.error.message);
  // Not from the API, but from something in front of it.
  return new DomainError("SERVICE_UNAVAILABLE", "Forge.ai is unavailable right now. Try again.");
}

/** Like `fetch`, but a connection that fails is a DomainError too. An abort stays an abort. */
export async function send(fetch: Fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (cause) {
    if (init.signal?.aborted) throw cause;
    const message = "Could not reach Forge.ai. Check your connection and try again.";
    throw new DomainError("SERVICE_UNAVAILABLE", message, { cause });
  }
}

export const jsonBody = (body: object) => ({
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export function messageOf(error: unknown): string {
  return error instanceof DomainError ? error.message : "Something went wrong. Try again.";
}

export const hasCode = (error: unknown, code: DomainError["code"]): boolean =>
  error instanceof DomainError && error.code === code;

/** For errors that were already shown, or that a query keeps. */
export const ignore = (): undefined => undefined;
