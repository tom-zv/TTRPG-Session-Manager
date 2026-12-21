import type { CombatEventRecord, EncounterCombatStats, UpdateCombatEventRequest } from "shared/DTO/combatStats.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import { encounterError } from "../../encounterApi.js";
import { requestJson } from "src/api/request.js";

export function getEncounterStats(system: SystemType, encounterId: number, signal: AbortSignal) {
  return requestJson<EncounterCombatStats>(
    `/api/${system}/encounters/${encounterId}/stats`,
    "Failed to load encounter statistics.",
    { signal },
    encounterError,
  );
}

export function updateCombatEvent(
  system: SystemType,
  encounterId: number,
  eventId: number,
  patch: UpdateCombatEventRequest,
) {
  return requestJson<CombatEventRecord>(
    `/api/${system}/encounters/${encounterId}/combat-events/${eventId}`,
    "Failed to update the combat event.",
    { method: "PATCH", body: JSON.stringify(patch) },
  );
}
