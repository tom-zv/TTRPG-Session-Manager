// Campaign scope for Compendium records: items, spells and entities follow the same contract.
//
// - A record is in every campaign, or only in the campaigns listed for it. The GM can change the
//   list at any time; a campaign taken off the list no longer has the record at all, for the GM too.
// - An every-campaign record's stored hidden flag is the library default, and each campaign may
//   override it (reveal or hide) without touching the others. A listed record has its own hidden
//   flag in each of its campaigns.
// - New manual records and duplicates default to only the campaign they are made in, hidden; the
//   GM may list more campaigns, choose every campaign, or show them when creating. Imports are in
//   every campaign with their existing defaults. Editing or re-importing never changes the
//   campaigns or a visibility choice.
// - Player reads name the campaign (`campaignId`); a GM read without one sees the library: the
//   every-campaign records with their defaults.

/** dnd5e and core IDs are signed INTs. */
const ID_MAX = 2_147_483_647;

/** At most this many campaigns in one record's list. */
export const COMPENDIUM_CAMPAIGN_LIMIT = 100;

export const isCompendiumId = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= ID_MAX;

/** A record's campaigns: null for every campaign, else the listed campaign IDs (at least one, ascending). */
export type CompendiumCampaigns = number[] | null;

function readCampaigns(value: unknown, path: string): { ok: true; value: CompendiumCampaigns } | { ok: false; error: string } {
  if (value === null) return { ok: true, value: null };
  if (!Array.isArray(value) || value.length === 0 || value.length > COMPENDIUM_CAMPAIGN_LIMIT || !value.every(isCompendiumId)) {
    return { ok: false, error: `${path} must be null (every campaign) or a list of 1 to ${COMPENDIUM_CAMPAIGN_LIMIT} campaign IDs.` };
  }
  return { ok: true, value: [...new Set(value)].sort((a, b) => a - b) };
}

/**
 * GM-only state of a record as the read's campaign sees it, or the library defaults for a read
 * without a campaign. Player responses never carry it.
 */
export interface CompendiumGmState {
  hidden: boolean;
  /** A listed record's campaigns, ascending; absent for an every-campaign record. */
  campaignIds?: number[];
  /** Every-campaign records: the library default, which `hidden` differs from only through an override. */
  libraryHidden?: boolean;
  /** Every-campaign records read in a campaign: that campaign overrides the library default. */
  overridden?: true;
}

/** Where a created record is and whether players there see it at first. */
export interface CompendiumPlacement {
  /** Every campaign (null) or the listed ones, which must include the campaign it is created in. */
  campaignIds: CompendiumCampaigns;
  /** Every campaign: the library default. Listed: its flag in each listed campaign. */
  hidden: boolean;
}

/** The form's default for a new record or a duplicate: only this campaign, hidden; in the library, every campaign, hidden. */
export const defaultPlacement = (campaignId: number | null): CompendiumPlacement =>
  ({ campaignIds: campaignId === null ? null : [campaignId], hidden: true });

export function validatePlacement(input: unknown): { ok: true; value: CompendiumPlacement } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "placement must give the record's campaigns (or null for every campaign) and whether it is hidden." };
  }
  const { campaignIds, hidden } = input as Record<string, unknown>;
  const campaigns = readCampaigns(campaignIds, "placement.campaignIds");
  if (!campaigns.ok) return campaigns;
  if (typeof hidden !== "boolean") return { ok: false, error: "placement.hidden must be true or false." };
  return { ok: true, value: { campaignIds: campaigns.value, hidden } };
}

/**
 * PUT .../:id/campaigns (GM): `{ campaignIds }` replaces the record's campaigns. A newly listed
 * campaign starts with the visibility the record had there (its override, else the library
 * default); a campaign taken off loses the record. Changing to every campaign keeps the listed
 * flags as overrides. Answers with the record as the read's campaign sees it, or null once that
 * campaign no longer has it.
 */
export interface CompendiumCampaignsInput {
  campaignIds: CompendiumCampaigns;
}

export function validateCampaignsInput(input: unknown): { ok: true; value: CompendiumCampaignsInput } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input) || !("campaignIds" in input)) {
    return { ok: false, error: "campaignIds must be null (every campaign) or a list of campaign IDs." };
  }
  const campaigns = readCampaigns((input as Record<string, unknown>).campaignIds, "campaignIds");
  return campaigns.ok ? { ok: true, value: { campaignIds: campaigns.value } } : campaigns;
}

/**
 * PUT .../:id/visibility (GM). Like every Compendium route, it reads in the campaign the query names
 * (`?campaignId=`), and answers with the record as that campaign sees it.
 * - `{ scope: "campaign", hidden }`: in that campaign. An every-campaign record gets an override; a
 *   listed record changes its flag there.
 * - `{ scope: "campaign", hidden: null }`: an every-campaign record follows the library default there again.
 * - `{ scope: "library", hidden }`: an every-campaign record's library default, for every campaign
 *   without an override.
 */
export type CompendiumVisibilityInput =
  | { scope: "campaign"; hidden: boolean | null }
  | { scope: "library"; hidden: boolean };

export function validateVisibilityInput(input: unknown): { ok: true; value: CompendiumVisibilityInput } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "The visibility change must give a scope and hidden." };
  }
  const { hidden, scope } = input as Record<string, unknown>;
  if (scope === "campaign") {
    return hidden === null || typeof hidden === "boolean"
      ? { ok: true, value: { scope, hidden } }
      : { ok: false, error: "hidden must be true, false or null." };
  }
  if (scope === "library") {
    return typeof hidden === "boolean" ? { ok: true, value: { scope, hidden } } : { ok: false, error: "hidden must be true or false." };
  }
  return { ok: false, error: "scope must be campaign or library." };
}
