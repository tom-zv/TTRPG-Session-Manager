import type { EncounterHistory, HistoryCursor } from "shared/DTO/encounterHistory.js";
import { requestJson } from "src/api/request.js";
import { EncounterApiError } from "../../encounterApi.js";

export function getHistory(encounterId: number, cursor: HistoryCursor | null, signal: AbortSignal) {
  const query = cursor ? "?" + new URLSearchParams({
    runId: cursor.runId,
    beforeVersion: String(cursor.beforeVersion),
  }) : "";
  return requestJson<EncounterHistory>(
    `/api/dnd5e/encounters/${encounterId}/history${query}`,
    "Could not load activity",
    { signal },
    async (response, message) => new EncounterApiError(message, response.status),
  );
}
