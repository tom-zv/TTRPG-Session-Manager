import type { QueryClient } from "@tanstack/react-query";
import type { UserPreferencesResponse } from "shared/DTO/users/types.js";
import { USER_KEYS } from "./query/keys.js";
import { overlappingWrites } from "./query/overlappingWrites.js";
import type { UserPreferences, UserPreferencesPatch } from "shared/domain/users/preferences.js";
import { requestJson } from "./request.js";

const beginWrite = overlappingWrites();

async function preferencesRequest(init: RequestInit, fallback: string): Promise<UserPreferences> {
  const data = await requestJson<UserPreferencesResponse>("/api/users/me/preferences", fallback, init);
  return data.preferences;
}

export async function getUserPreferences(signal?: AbortSignal): Promise<UserPreferences> {
  return preferencesRequest({ method: "GET", signal }, "Failed to load preferences");
}

export async function patchUserPreferences(patch: UserPreferencesPatch): Promise<UserPreferences> {
  return preferencesRequest({ method: "PATCH", body: JSON.stringify(patch) }, "Failed to save preferences");
}

/** Feedback and personal defaults share one locked row. The account ID scopes the cache only. */
export async function saveUserPreferences(client: QueryClient, userId: number, patch: UserPreferencesPatch) {
  const write = beginWrite(client, userId);
  const queryKey = USER_KEYS.preferences(userId);
  try {
    const saved = await patchUserPreferences(patch);
    await client.cancelQueries({ queryKey });
    if (!write.hasOverlap()) client.setQueryData(queryKey, saved);
  } finally {
    write.finish();
    if (write.hasOverlap()) await client.invalidateQueries({ queryKey });
  }
}
