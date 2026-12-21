import { requestJson, readFailure } from "src/api/request.js";
import type { OpeningHpReview } from "shared/domain/encounters/dnd5e/openingHp.js";

/** The status tells a board that has left setup (409) from a read that only failed. */
export class StartReadError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "StartReadError";
  }
}

async function failure(response: Response, fallback: string) {
  return new StartReadError((await readFailure(response, fallback)).message, response.status);
}

/** What a Start at this moment would claim. Never cached: a sheet edit or another fight's Start changes it
 * without moving the board version. */
export function readOpeningHp(campaignId: number, encounterId: number, signal?: AbortSignal): Promise<OpeningHpReview> {
  return requestJson<OpeningHpReview>(
    `/api/dnd5e/encounters/${encounterId}/opening-hp?campaignId=${campaignId}`,
    "Could not read the starting HP",
    { signal, cache: "no-store" },
    failure,
  );
}

/** Saves a new name. The live board keeps its old copy until it is opened again. */
export async function renameEncounter(encounterId: number, name: string): Promise<void> {
  await requestJson<unknown>(
    `/api/dnd5e/encounters/${encounterId}`,
    "Could not rename the encounter",
    { method: "PUT", body: JSON.stringify({ data: { name } }) },
    failure,
  );
}
