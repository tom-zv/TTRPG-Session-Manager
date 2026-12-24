import type { QueryClient } from "@tanstack/react-query";
import type { UserPreferencesResponse } from "shared/DTO/users/types.js";
import { USER_KEYS } from "./query/keys.js";
import { overlappingWrites } from "./query/overlappingWrites.js";
import type { UserPreferences, UserPreferencesPatch } from "shared/domain/users/preferences.js";
import { readFailure, requestJson } from "./request.js";

const beginWrite = overlappingWrites();

type PreferenceSession = {
  token: string;
  isGm: boolean;
  scope: number;
  queryKey: readonly unknown[];
};

/** The last session of each account. Keep the token out of query keys. */
const sessions = new Map<number, PreferenceSession>();
let nextScope = 0;

/**
 * One session per account and token, so checking a session again keeps what is under way in it. A new sign-in
 * brings a new token. A changed role starts anew too, as the server answers another role differently.
 */
export function preferenceSession({ id, isGm = false }: { id: number; isGm?: boolean }, sessionToken: string): PreferenceSession {
  const existing = sessions.get(id);
  if (existing?.token === sessionToken && existing.isGm === isGm) return existing;
  const scope = ++nextScope;
  const session = { token: sessionToken, isGm, scope, queryKey: [...USER_KEYS.preferences(id), scope] };
  sessions.set(id, session);
  return session;
}

function checkSession({ token }: PreferenceSession) {
  if (!token || localStorage.getItem("sessionToken") !== token) {
    throw new Error("Session changed. Reload before editing preferences.");
  }
}

/** The server answered that nothing was saved. Any other failure of a save leaves that unknown. */
export class PreferencesRefusedError extends Error {}

const preferencesError = async (response: Response, fallback: string): Promise<Error> => {
  const { message } = await readFailure(response, fallback);
  return response.status < 500 ? new PreferencesRefusedError(message) : new Error(message);
};

async function preferencesRequest(session: PreferenceSession, init: RequestInit, fallback: string): Promise<UserPreferences> {
  checkSession(session);
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${session.token}` };
  const data = await requestJson<UserPreferencesResponse>("/api/users/me/preferences", fallback, { ...init, headers }, preferencesError);
  checkSession(session);
  return data.preferences;
}

export async function getUserPreferences(session: PreferenceSession, signal?: AbortSignal): Promise<UserPreferences> {
  return preferencesRequest(session, { method: "GET", signal }, "Failed to load preferences");
}

export function preferencesQuery(session: PreferenceSession) {
  const queryFn = ({ signal }: { signal: AbortSignal }) => getUserPreferences(session, signal);
  return { queryKey: session.queryKey, queryFn };
}

export async function patchUserPreferences(session: PreferenceSession, patch: UserPreferencesPatch): Promise<UserPreferences> {
  return preferencesRequest(session, { method: "PATCH", body: JSON.stringify(patch) }, "Failed to save preferences");
}

/** Feedback and personal defaults share one locked row. Reconcile only in the opening session. */
export async function saveUserPreferences(client: QueryClient, session: PreferenceSession, patch: UserPreferencesPatch) {
  checkSession(session);
  const write = beginWrite(client, session.scope);
  const { queryKey } = session;
  try {
    const saved = await patchUserPreferences(session, patch);
    checkSession(session);
    await client.cancelQueries({ queryKey });
    checkSession(session);
    if (!write.hasOverlap()) client.setQueryData(queryKey, saved);
  } finally {
    write.finish();
    if (write.hasOverlap() && localStorage.getItem("sessionToken") === session.token) {
      await client.invalidateQueries({ queryKey });
    }
  }
}
