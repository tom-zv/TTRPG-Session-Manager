import type { ActionUseReceipt, EncounterHistory, HistoryAction, HistoryCursor, RewindPreview } from "shared/DTO/encounterHistory.js";
import { requestJson } from "src/api/request.js";
import { EncounterApiError } from "../../encounterApi.js";

/** Whether undone actions are listed. The GM's reads always choose. */
export type UndoneRows = "hide" | "show";

/** `mine` asks for a player's list of originals: true leaves only what they submitted. */
export type HistoryChoice = { undone?: UndoneRows; mine?: boolean; limit?: number };

export function getHistory(encounterId: number, cursor: HistoryCursor | null, signal: AbortSignal | undefined, { undone, mine, limit }: HistoryChoice = {}) {
  const params = new URLSearchParams({
    ...(cursor && { runId: cursor.runId, beforeVersion: String(cursor.beforeVersion) }),
    ...(undone && { undone }),
    ...(mine !== undefined && { mine: mine ? "1" : "0" }),
    ...(limit !== undefined && { limit: String(limit) }),
  });
  const query = params.size ? `?${params}` : "";
  return requestJson<EncounterHistory>(
    `/api/dnd5e/encounters/${encounterId}/history${query}`,
    "Could not load activity",
    { signal },
    async (response, message) => new EncounterApiError(message, response.status),
  );
}

export function getUseReceipt(encounterId: number, runId: string, useId: string, signal?: AbortSignal) {
  return requestJson<ActionUseReceipt>(
    `/api/dnd5e/encounters/${encounterId}/history/${encodeURIComponent(runId)}/uses/${encodeURIComponent(useId)}`,
    "Could not check whether the action was saved",
    { signal },
  );
}

/** One action as a player's list has it, or no entry while that list has no such row. */
export async function getOriginal(encounterId: number, { operationId, version, runId }: { operationId: string; version: number; runId: string }, signal?: AbortSignal) {
  const page = await getHistory(encounterId, { runId, beforeVersion: version + 1 }, signal, { mine: false, limit: 1 });
  return { runId: page.runId, version: page.version, phase: page.phase, entry: page.entries.find(row => row.operationId === operationId) };
}
export type Original = Awaited<ReturnType<typeof getOriginal>>;

/** Everything that a rewind to before this action covers, or its Redo with all that was undone together. */
export function getGroupPreview(encounterId: number, operationId: string, kind: "rewind" | "redo", signal?: AbortSignal) {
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
