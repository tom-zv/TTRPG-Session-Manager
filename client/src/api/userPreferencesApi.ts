import type { QueryClient } from "@tanstack/react-query";
import type { UserPreferencesResponse } from "shared/DTO/users/types.js";
import { USER_KEYS } from "./query/keys.js";
import { overlappingWrites } from "./query/overlappingWrites.js";
import type { UserPreferences, UserPreferencesPatch } from "shared/domain/users/preferences.js";
import { requestJson } from "./request.js";

const beginWrite = overlappingWrites();

type PreferenceSession = {
  token: string;
  scope: number;
  queryKey: readonly unknown[];
};

// AuthProvider supplies a fresh user object on sign-in. Keep the token out of query keys.
const sessions = new WeakMap<{ id: number }, PreferenceSession>();
let nextScope = 0;

export function preferenceSession(currentUser: { id: number }, sessionToken: string): PreferenceSession {
  const existing = sessions.get(currentUser);
  if (existing?.token === sessionToken) return existing;
  const scope = ++nextScope;
  const session = { token: sessionToken, scope, queryKey: [...USER_KEYS.preferences(currentUser.id), scope] };
  sessions.set(currentUser, session);
  return session;
}

function checkSession({ token }: PreferenceSession) {
  if (!token || localStorage.getItem("sessionToken") !== token) {
    throw new Error("Session changed. Reload before editing preferences.");
  }
}

async function preferencesRequest(session: PreferenceSession, init: RequestInit, fallback: string): Promise<UserPreferences> {
  checkSession(session);
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${session.token}` };
  const data = await requestJson<UserPreferencesResponse>("/api/users/me/preferences", fallback, { ...init, headers });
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
