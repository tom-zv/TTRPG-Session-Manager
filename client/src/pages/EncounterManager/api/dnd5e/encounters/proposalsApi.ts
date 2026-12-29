import type { ProposalCommand, ProposalList } from "shared/DTO/actionProposals.js";
import { requestJson } from "src/api/request.js";
import { EncounterApiError, encounterError } from "../../encounterApi.js";

const url = (encounterId: number, runId: string) =>
  `/api/dnd5e/encounters/${encounterId}/history/${encodeURIComponent(runId)}/proposals`;

/** Open requests to the GM. The server decides who reads which, and what of each. */
export async function getProposals(encounterId: number, runId: string, signal?: AbortSignal): Promise<ProposalList> {
  try {
    return await requestJson<ProposalList>(url(encounterId, runId), "Could not load pending actions", { signal }, encounterError);
  } catch (error) {
    // A refusal takes back what was read before.
    if (error instanceof EncounterApiError && [401, 403, 404].includes(error.status)) return { proposals: [] };
    throw error;
  }
}

export function postProposal(encounterId: number, runId: string, command: ProposalCommand) {
  return requestJson<ProposalList>(url(encounterId, runId), "Could not update the pending action",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) }, encounterError);
}
