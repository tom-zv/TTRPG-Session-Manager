import type { CombatEventRecord, EncounterCombatStats, UpdateCombatEventRequest } from "shared/DTO/combatStats.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";

async function readResponse<T>(response: Response, fallback: string): Promise<T> {
  if (response.ok) return response.json();
  const body: unknown = await response.json().catch(() => null);
  const detail = typeof body === "object" && body !== null && "message" in body && typeof body.message === "string"
    ? body.message
    : fallback;
  throw new Error(detail);
}

export async function getEncounterStats(system: SystemType, encounterId: number, signal: AbortSignal) {
  const response = await fetch(`/api/${system}/encounters/${encounterId}/stats`, {
    signal,
    headers: authenticatedJsonHeaders(),
    credentials: "include",
  });
  return readResponse<EncounterCombatStats>(response, "Failed to load encounter statistics.");
}

export async function updateCombatEvent(
  system: SystemType,
  encounterId: number,
  eventId: number,
  patch: UpdateCombatEventRequest,
) {
  const response = await fetch(`/api/${system}/encounters/${encounterId}/combat-events/${eventId}`, {
    method: "PATCH",
    headers: authenticatedJsonHeaders(),
    credentials: "include",
    body: JSON.stringify(patch),
  });
  return readResponse<CombatEventRecord>(response, "Failed to update the combat event.");
}
