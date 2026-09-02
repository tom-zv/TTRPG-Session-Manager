import type { PcBuildSave, PcSheet, PcSheetCommand, PcSheetConflict } from "shared/DTO/pcSheets/types.js";
import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";
import { WriteValidationError, writeFailure } from "src/api/writeFailure.js";
import type { PcCommandOutcome } from "../components/pcSheet/adapter.js";

const url = (campaignId: number, entityId: number, suffix = "") =>
  `/api/dnd5e/entities/${entityId}/pc-sheet${suffix}?campaignId=${campaignId}`;

export class PcSheetUnavailableError extends Error {
  constructor() {
    super("The character sheet is unavailable.");
    this.name = "PcSheetUnavailableError";
  }
}

async function read(campaignId: number, entityId: number, signal?: AbortSignal): Promise<PcSheet> {
  const response = await fetch(url(campaignId, entityId), {
    headers: authenticatedJsonHeaders(), credentials: "include", signal,
  });
  if ([401, 403, 404].includes(response.status)) throw new PcSheetUnavailableError();
  if (!response.ok) throw await writeFailure(response, "Failed to load the character sheet");
  return await response.json() as PcSheet;
}

async function write(
  campaignId: number, entityId: number, suffix: string, method: "PUT" | "POST",
  body: PcBuildSave | PcSheetCommand,
): Promise<PcCommandOutcome> {
  try {
    const response = await fetch(url(campaignId, entityId, suffix), {
      method, headers: authenticatedJsonHeaders(), credentials: "include", body: JSON.stringify(body),
    });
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
async function spellListIds(campaignId: number | null, optionId: number, signal?: AbortSignal): Promise<number[]> {
  const query = `listOptionId=${optionId}${campaignId === null ? "" : `&campaignId=${campaignId}`}`;
  const response = await fetch(`/api/dnd5e/spells?${query}`, { headers: authenticatedJsonHeaders(), credentials: "include", signal });
  if (!response.ok) throw await writeFailure(response, "Failed to load the class's spell list");
  return ((await response.json()) as { spells: { id: number }[] }).spells.map(spell => spell.id);
}

export const PcSheetApi = {
  read,
  spellListIds,
  saveBuild: (campaignId: number, entityId: number, build: PcBuildSave) =>
    write(campaignId, entityId, "/build", "PUT", build),
  command: (campaignId: number, entityId: number, command: PcSheetCommand) =>
    write(campaignId, entityId, "/commands", "POST", command),
};
