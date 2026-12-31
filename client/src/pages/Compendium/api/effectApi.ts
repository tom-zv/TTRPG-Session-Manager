import type {
  EffectCampaignsInput, EffectChoice, EffectChoiceInput, EffectDuplicateInput, EffectEditInput, EffectOffer, EffectRevision,
  EffectRow, EffectShareInput, EffectSourceKind, EffectSuggestion, EffectVisibilityInput, LibraryEffect,
} from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { inCampaign, readFailure, requestJson } from "src/api/request.js";
import { writeFailure } from "src/api/writeFailure.js";

const base = "/api/dnd5e/effects";

export const listEffects = (campaignId: number | null, signal: AbortSignal) =>
  requestJson<EffectOffer[]>(inCampaign(base, campaignId), "Could not load effects.", { signal });

export const listEffectRows = (campaignId: number | null, signal: AbortSignal) =>
  requestJson<EffectRow[]>(inCampaign(`${base}/rows`, campaignId), "Could not load effects.", { signal });

export const listLinkedEffects = (campaignId: number | null, kind: EffectSourceKind, id: number, signal: AbortSignal) =>
  requestJson<LibraryEffect[]>(inCampaign(`${base}/linked/${kind}/${id}`, campaignId), "Could not load effects.", { signal });

export class EffectUnavailable extends Error {}

export const readEffect = (campaignId: number | null, id: number, signal: AbortSignal) =>
  requestJson<LibraryEffect>(inCampaign(`${base}/${id}`, campaignId), "Could not load effect.", { signal },
    async (response, fallback) => {
      const { message } = await readFailure(response, fallback);
      return response.status === 404 ? new EffectUnavailable(message) : new Error(message);
    });

export type EffectWrite =
  | { action: "create"; input: EffectPreset }
  | { action: "edit"; id: number; input: EffectEditInput }
  | { action: "duplicate"; id: number; input: EffectDuplicateInput }
  | { action: "share"; id: number; input: EffectShareInput }
  | { action: "visibility"; id: number; input: EffectVisibilityInput }
  | { action: "campaigns"; id: number; input: EffectCampaignsInput }
  | { action: "delete" | "reset"; id: number; input: EffectRevision };

export function writeEffect(campaignId: number | null, command: EffectWrite) {
  const { action, input } = command;
  const path = action === "create" ? base
    : action === "edit" || action === "delete" ? `${base}/${command.id}` : `${base}/${command.id}/${action}`;
  const method = action === "delete" ? "DELETE"
    : action === "create" || action === "duplicate" || action === "reset" ? "POST" : "PUT";
  return requestJson<LibraryEffect | null | undefined>(inCampaign(path, campaignId), "Could not save effect.",
    { method, body: JSON.stringify(input) }, effectFailure);
}

export class EffectConflict extends Error {
  constructor(message: string, readonly currentRevision?: number) {
    super(message);
  }
}

async function effectFailure(response: Response, fallback: string) {
  if (response.status !== 409) return writeFailure(response, fallback);
  const { message, body } = await readFailure(response, fallback);
  const revision = body.currentRevision ?? body.revision;
  return new EffectConflict(message, typeof revision === "number" ? revision : undefined);
}

export const listEffectSuggestions = (campaignId: number, entityId: number, signal: AbortSignal) =>
  requestJson<EffectSuggestion[]>(inCampaign(`${base}/suggestions/${entityId}`, campaignId),
    "Could not load suggestions.", { signal });

const preferenceUrl = (campaignId: number, entityId: number, id: number) =>
  inCampaign(`${base}/${id}/preferences/${entityId}`, campaignId);

export const readEffectChoice = (campaignId: number, entityId: number, id: number, signal: AbortSignal) =>
  requestJson<EffectChoice | null>(preferenceUrl(campaignId, entityId, id), "Could not load character defaults.",
    { signal }, async (response, fallback) => {
      const { message } = await readFailure(response, fallback);
      return [401, 403, 404].includes(response.status) ? new EffectUnavailable(message) : new Error(message);
    });

export const writeEffectChoice = (campaignId: number, entityId: number, id: number, input: EffectChoiceInput) =>
  requestJson<void>(preferenceUrl(campaignId, entityId, id), "Could not save character defaults.",
    { method: "PUT", body: JSON.stringify(input) }, writeFailure);
