import type { EncounterHistory, HistoryAction, HistoryCursor, RewindPreview } from "shared/DTO/encounterHistory.js";
import { requestJson } from "src/api/request.js";
import { EncounterApiError } from "../../encounterApi.js";

/** Whether undone actions are listed. The GM's reads always choose. */
export type UndoneRows = "hide" | "show";

export function getHistory(encounterId: number, cursor: HistoryCursor | null, signal: AbortSignal, undone?: UndoneRows) {
  const params = new URLSearchParams({
    ...(cursor && { runId: cursor.runId, beforeVersion: String(cursor.beforeVersion) }),
    ...(undone && { undone }),
  });
  const query = params.size ? `?${params}` : "";
  return requestJson<EncounterHistory>(
    `/api/dnd5e/encounters/${encounterId}/history${query}`,
    "Could not load activity",
    { signal },
    async (response, message) => new EncounterApiError(message, response.status),
  );
}

/** Everything that a rewind to before this action covers, or its Redo with all that was undone together. */
export function getGroupPreview(encounterId: number, operationId: string, kind: "rewind" | "redo", signal: AbortSignal) {
  return requestJson<RewindPreview>(
    `/api/dnd5e/encounters/${encounterId}/history/${encodeURIComponent(operationId)}/rewind-preview${kind === "redo" ? "?kind=redo" : ""}`,
    "Could not preview this correction",
    { signal },
  );
}

/** One action by its ID, whatever a page lists. For the GM alone. */
export function getAction(encounterId: number, operationId: string, signal?: AbortSignal) {
  return requestJson<HistoryAction>(
    `/api/dnd5e/encounters/${encounterId}/history/${encodeURIComponent(operationId)}`,
    "Could not read this action",
    { signal },
  );
}
