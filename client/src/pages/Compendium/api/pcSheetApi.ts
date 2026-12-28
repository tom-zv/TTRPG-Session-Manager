import type { ArtificerOptions } from "shared/DTO/pcSheets/artificer.js";
import type { PcSpellListQuery } from "shared/domain/encounters/dnd5e/pcSpellLists.js";
import type { PcBuildSave, PcPartyLevelGrant, PcPartyLevels, PcSheet, PcSheetCommand, PcSheetConflict } from "shared/DTO/pcSheets/types.js";
import { inCampaign, requestJson, send } from "src/api/request.js";
import { WriteValidationError, writeFailure } from "src/api/writeFailure.js";
import type { PcCommandOutcome } from "../components/pcSheet/adapter.js";

const url = (campaignId: number, entityId: number, suffix = "") =>
  inCampaign(`/api/dnd5e/entities/${entityId}/pc-sheet${suffix}`, campaignId);

export class PcSheetUnavailableError extends Error {
  constructor() {
    super("The character sheet is unavailable.");
    this.name = "PcSheetUnavailableError";
  }
}

async function read(campaignId: number, entityId: number, signal?: AbortSignal): Promise<PcSheet> {
  const response = await send(url(campaignId, entityId), { signal });
  if ([401, 403, 404].includes(response.status)) throw new PcSheetUnavailableError();
  if (!response.ok) throw await writeFailure(response, "Failed to load the character sheet");
  return await response.json() as PcSheet;
}

async function write(
  campaignId: number, entityId: number, suffix: string, method: "PUT" | "POST",
  body: PcBuildSave | PcSheetCommand,
): Promise<PcCommandOutcome> {
  try {
    const response = await send(url(campaignId, entityId, suffix), { method, body: JSON.stringify(body) });
    if ([401, 403, 404].includes(response.status)) return { kind: "unavailable" };
    if (response.status === 409) {
      const conflict = await response.json().catch(() => null) as Partial<PcSheetConflict> | null;
      if (conflict?.sheet) {
        return {
          kind: "conflict",
          sheet: conflict.sheet,
          reason: conflict.message ?? "The character sheet changed.",
          ...(conflict.reason ? { code: conflict.reason } : {}),
        };
      }
      const message = conflict?.message ?? "The character sheet could not be saved.";
      return { kind: "failed", message: `${message} Refresh the character sheet before making changes.`, retryable: true };
    }
    if (!response.ok) {
      const error = await writeFailure(response, "Failed to save the character sheet");
      if (error instanceof WriteValidationError) return { kind: "invalid", issues: error.issues };
      if (response.status === 400) return { kind: "invalid", issues: [{ path: "", message: error.message }] };
      return { kind: "failed", message: error.message, retryable: response.status >= 500 };
    }
    return { kind: "ok", sheet: await response.json() as PcSheet };
  } catch (error) {
    return { kind: "failed", message: error instanceof Error ? error.message : "The request failed.", retryable: true };
  }
}

/** The IDs of the spells on a class's or subclass's list (design §7), as the viewer sees them in the campaign. */
async function spellListIds(campaignId: number | null, optionId: number, signal?: AbortSignal, listOwners?: PcSpellListQuery["listOwners"]): Promise<number[]> {
  const params = new URLSearchParams({ listOptionId: String(optionId) });
  if (listOwners) params.set("listOwners", JSON.stringify(listOwners));
  const data = await requestJson<{ spells: { id: number }[] }>(
    inCampaign(`/api/dnd5e/spells?${params}`, campaignId), "Failed to load the class's spell list", { signal }, writeFailure,
  );
  return data.spells.map(spell => spell.id);
}

const partyLevelsUrl = (campaignId: number) => inCampaign("/api/dnd5e/party-levels", campaignId);

/** The campaign's party characters with their levels, in name order (GM). */
const partyLevels = (campaignId: number, signal?: AbortSignal) =>
  requestJson<PcPartyLevels>(partyLevelsUrl(campaignId), "Failed to load the party's levels", { signal }, writeFailure);

/** Raises each character's granted level to `toLevel`; answers the party's levels after the grants (GM). */
const grantPartyLevels = (campaignId: number, grant: PcPartyLevelGrant) =>
  requestJson<PcPartyLevels>(partyLevelsUrl(campaignId), "Failed to grant the levels", { method: "POST", body: JSON.stringify(grant) }, writeFailure);

export const PcSheetApi = {
  read,
  spellListIds,
  artificer: (campaignId: number, entityId: number, craft: string | undefined, signal?: AbortSignal) => requestJson<ArtificerOptions>(
    url(campaignId, entityId, craft === undefined ? "/artificer" : `/artificer?craft=${encodeURIComponent(craft)}`),
    "Failed to load Artificer options", { signal }, writeFailure,
  ),
  partyLevels,
  grantPartyLevels,
  saveBuild: (campaignId: number, entityId: number, build: PcBuildSave) =>
    write(campaignId, entityId, "/build", "PUT", build),
  command: (campaignId: number, entityId: number, command: PcSheetCommand) =>
    write(campaignId, entityId, "/commands", "POST", command),
};
