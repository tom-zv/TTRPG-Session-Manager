import type { UserPreferences } from "shared/domain/users/preferences.js";
import { requestJson } from "./request.js";

type EncounterDefaultsPatch = Pick<UserPreferences, "encounterDefaults">;

async function preferencesRequest(init: RequestInit, fallback: string): Promise<UserPreferences> {
  const data = await requestJson<{ preferences: UserPreferences }>("/api/users/me/preferences", fallback, init);
  return data.preferences;
}

export async function getUserPreferences(): Promise<UserPreferences> {
  return preferencesRequest({ method: "GET" }, "Failed to load preferences");
}

export async function patchUserPreferences(patch: EncounterDefaultsPatch): Promise<UserPreferences> {
  return preferencesRequest({ method: "PATCH", body: JSON.stringify(patch) }, "Failed to save preferences");
}
