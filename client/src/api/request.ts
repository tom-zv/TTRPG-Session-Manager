import { authenticatedJsonHeaders } from "./requestHeaders.js";
import { reportSessionRefused } from "./sessionRefused.js";

export interface FailureBody {
  message: string;
  body: Record<string, unknown>;
}

/** Reads an error answer; `fallback` when it has no JSON body or no message. */
export async function readFailure(response: Response, fallback: string): Promise<FailureBody> {
  const parsed: unknown = await response.json().catch(() => ({}));
  const body = typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : {};
  const message = typeof body.message === "string" && body.message ? body.message : fallback;
  return { message, body };
}

/** Their 401 is an answer to the caller: a wrong password, or the session check itself. */
const OWN_401 = ["/api/auth/login", "/api/auth/user-session"];

/**
 * `fetch` with the session headers and cookies. `init.headers` replaces the default headers
 * (a call that sends no token or no JSON type passes its own). A 401 reports the
 * session as refused; otherwise it does not look at the status.
 */
export async function send(url: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(url, { headers: authenticatedJsonHeaders(), credentials: "include", ...init });
  if (response.status === 401 && !OWN_401.includes(url)) reportSessionRefused();
  return response;
}

/** `send`, then the JSON body; undefined on 204. `toError` builds the module's own error class. */
export async function requestJson<T>(
  url: string,
  fallback: string,
  init?: RequestInit,
  toError: (response: Response, fallback: string) => Promise<Error> = defaultError,
): Promise<T> {
  const response = await send(url, init);
  if (!response.ok) throw await toError(response, fallback);
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

async function defaultError(response: Response, fallback: string): Promise<Error> {
  return new Error((await readFailure(response, fallback)).message);
}

/** Adds `campaignId` to the query string, after `?` or `&`; unchanged for null. */
export function inCampaign(path: string, campaignId: number | null): string {
  if (campaignId === null) return path;
  return `${path}${path.includes("?") ? "&" : "?"}campaignId=${campaignId}`;
}
