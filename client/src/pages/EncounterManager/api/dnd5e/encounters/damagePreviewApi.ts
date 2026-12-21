import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { inSession } from "src/api/campaignsApi.js";
import { readFailure, requestJson } from "src/api/request.js";
import { EncounterApiError } from "../../encounterApi.js";

export interface DamagePreviewRequest {
  campaignId: number;
  encounterId: number;
  /** The run the caller is drawing. Null for a fight without a recorded run, never for an unknown one. */
  runId: string | null;
  /** Null is a deliberate choice of no combatant as source. */
  sourceId: number | null;
  /** Distinct instance IDs. The answer keeps their order. */
  targetIds: readonly number[];
}

/** The fight was reset, restarted or got its first recorded run. Asking again for the old run cannot help. */
export class DamagePreviewRunError extends Error {
  constructor() {
    super("Combat changed. Review the hit and try again.");
    this.name = "DamagePreviewRunError";
  }
}

async function previewError(response: Response, fallback: string): Promise<EncounterApiError> {
  return new EncounterApiError((await readFailure(response, fallback)).message, response.status);
}

/** Whether the answer names the encounter, source and targets that were asked for, in order. */
function answers({ encounterId, source, recipients }: DamagePreview, request: DamagePreviewRequest): boolean {
  return encounterId === request.encounterId
    && (source?.instanceId ?? null) === request.sourceId
    && recipients.length === request.targetIds.length
    && recipients.every(({ recipient, facts }, index) =>
      recipient.instanceId === request.targetIds[index] && facts.targetId === recipient.instanceId);
}

/** What `sessionToken` may use to work out a hit. Rejects an answer about any other hit or run. */
export async function getDamagePreview(
  request: DamagePreviewRequest,
  sessionToken: string,
  signal: AbortSignal,
): Promise<DamagePreview> {
  const query = new URLSearchParams({
    campaignId: String(request.campaignId),
    sourceId: request.sourceId === null ? "none" : String(request.sourceId),
    targetIds: request.targetIds.join(","),
  });
  const fallback = "Could not load the damage preview";
  const preview = await inSession(sessionToken, () => requestJson<DamagePreview>(
    `/api/dnd5e/encounters/${request.encounterId}/damage-preview?${query}`, fallback, { signal }, previewError,
  ));
  // A reset fight reuses instance IDs, so its run decides before its members do.
  if (preview.runId !== request.runId) throw new DamagePreviewRunError();
  if (!answers(preview, request)) throw new Error(fallback);
  return preview;
}
