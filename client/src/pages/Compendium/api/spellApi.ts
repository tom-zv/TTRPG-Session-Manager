import type { CompendiumCampaigns, CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type {
  Spell, SpellCampaignsResult, SpellCreateRequest, SpellUsageScope, SpellDuplicateInput, SpellInput, SpellLists, SpellSummary, SpellUsage, SpellVisibilityInput,
  SpellWriteResult,
} from "shared/domain/dnd5e/spell.js";
import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";
import { writeFailure } from "src/api/writeFailure.js";

// The D&D 5e spell catalog (/api/dnd5e/spells). Every route needs a signed-in user and reads in the
// campaign it names (a player must name one; a GM without one reads the shared library). A hidden
// spell reads like a missing one.

const BASE = "/api/dnd5e/spells";

/** The campaign of a read or write, as every spell route takes it. */
const scoped = (path: string, campaignId: number | null) =>
  (campaignId === null ? path : `${path}?campaignId=${campaignId}`);

async function requestJson<T>(url: string, failure: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    method: "GET",
    ...init,
    headers: authenticatedJsonHeaders(),
    credentials: "include",
  });
  if (!response.ok) throw await writeFailure(response, failure);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

/** Each spell's list change still in flight in this tab; the next one for that spell waits for it. */
const listChanges = new Map<number, Promise<unknown>>();

export const SpellApi = {
  /** Every spell available to this viewer in the campaign, as a summary; the browser filters on the client. */
  async getIndex(campaignId: number | null, signal?: AbortSignal): Promise<SpellSummary[]> {
    const data = await requestJson<{ spells: SpellSummary[] }>(scoped(BASE, campaignId), "Failed to load spells", { signal });
    return data.spells;
  },

  /** The spell, or null when it is not available to this viewer in the campaign (hidden, another campaign's or missing). */
  async getSpell(id: number, campaignId: number | null, signal?: AbortSignal): Promise<Spell | null> {
    const response = await fetch(scoped(`${BASE}/${id}`, campaignId), {
      headers: authenticatedJsonHeaders(),
      credentials: "include",
      signal,
    });
    if (response.status === 404) return null;
    if (!response.ok) throw await writeFailure(response, "Failed to load the spell");
    return ((await response.json()) as { spell: Spell }).spell;
  },

  /** GM only: what uses the spell in the selected campaign or all affected campaigns. */
  async getUsage(id: number, campaignId: number | null, scope: SpellUsageScope, signal?: AbortSignal): Promise<SpellUsage> {
    const url = scoped(`${BASE}/${id}/usage`, campaignId);
    const path = scope === "affected" ? `${url}${campaignId === null ? "?" : "&"}scope=affected` : url;
    return requestJson<SpellUsage>(path, "Failed to load what uses the spell", { signal });
  },

  /** GM only: the classes and subclasses in the campaign whose list has the spell. */
  async getLists(id: number, campaignId: number | null): Promise<SpellLists> {
    return requestJson<SpellLists>(scoped(`${BASE}/${id}/lists`, campaignId), "Failed to load the spell's class lists");
  },

  /** GM only: replaces those lists; answers them as stored. */
  async setLists(id: number, lists: SpellLists, campaignId: number | null): Promise<SpellLists> {
    return requestJson<SpellLists>(scoped(`${BASE}/${id}/lists`, campaignId), "Failed to change the spell's class lists", {
      method: "PUT",
      body: JSON.stringify(lists),
    });
  },

  /** GM only: the spells on a class's or subclass's list, as summaries. */
  async getListSpells(optionId: number, campaignId: number | null, signal?: AbortSignal): Promise<SpellSummary[]> {
    const query = new URLSearchParams({ listOptionId: String(optionId), ...(campaignId === null ? {} : { campaignId: String(campaignId) }) });
    const data = await requestJson<{ spells: SpellSummary[] }>(`${BASE}?${query}`, "Failed to load the spell list", { signal });
    return data.spells;
  },

  /**
   * GM only: puts the spell on these classes' lists and takes it off those, keeping its other lists.
   * The endpoint replaces the lists, so each change reads them just before writing, and changes to
   * one spell run one after another in this tab: two quick changes never drop each other.
   */
  changeLists(id: number, { add = [], remove = [] }: { add?: number[]; remove?: number[] }, campaignId: number | null): Promise<SpellLists> {
    const run = (listChanges.get(id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const { optionIds } = await SpellApi.getLists(id, campaignId);
      const kept = optionIds.filter(optionId => !remove.includes(optionId));
      return SpellApi.setLists(id, { optionIds: [...kept, ...add.filter(optionId => !kept.includes(optionId))] }, campaignId);
    });
    listChanges.set(id, run);
    const settle = () => {
      if (listChanges.get(id) === run) listChanges.delete(id);
    };
    run.then(settle, settle);
    return run;
  },

  /**
   * Created in `campaignId`, in the campaigns `placement` lists (or every one); answered as that campaign
   * sees it. With `derivedFromId` (a "Duplicate as homebrew" draft) the same body goes to that spell's
   * duplicate endpoint, which records where the copy came from (SpellDuplicateRequest).
   */
  async createSpell(input: SpellInput, placement: CompendiumPlacement, campaignId: number | null, derivedFromId?: number): Promise<Spell> {
    const body: SpellCreateRequest = { ...input, placement };
    const url = derivedFromId === undefined ? BASE : `${BASE}/${derivedFromId}/duplicate`;
    const data = await requestJson<{ spell: Spell }>(scoped(url, campaignId), "Failed to create the spell", {
      method: "POST",
      body: JSON.stringify(body),
    });
    return data.spell;
  },

  /** The saved spell, and `renamed` (counts per family) when its name or source changed and the references were repaired. */
  async updateSpell(id: number, input: SpellInput, campaignId: number | null): Promise<SpellWriteResult> {
    return await requestJson<SpellWriteResult>(scoped(`${BASE}/${id}`, campaignId), "Failed to save the spell", {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  async setVisibility(id: number, change: SpellVisibilityInput, campaignId: number | null): Promise<Spell> {
    const data = await requestJson<{ spell: Spell }>(scoped(`${BASE}/${id}/visibility`, campaignId), "Failed to change the spell's visibility", {
      method: "PUT",
      body: JSON.stringify(change),
    });
    return data.spell;
  },

  /** Every campaign (null) or only the listed ones; null answer: `campaignId` no longer has the spell. */
  async setCampaigns(id: number, campaignIds: CompendiumCampaigns, campaignId: number | null): Promise<Spell | null> {
    const data = await requestJson<SpellCampaignsResult>(scoped(`${BASE}/${id}/campaigns`, campaignId), "Failed to change the spell's campaigns", {
      method: "PUT",
      body: JSON.stringify({ campaignIds }),
    });
    return data.spell;
  },

  /** GM only: the imported version as the PUT body takes it; fails for a homebrew spell. */
  async getOfficial(id: number, campaignId: number | null, signal?: AbortSignal): Promise<SpellInput> {
    const data = await requestJson<{ spell: SpellInput }>(scoped(`${BASE}/${id}/official`, campaignId), "Failed to load the official spell", { signal });
    return data.spell;
  },

  /** GM only: restores the official version; `renamed` counts the references that followed a name change. */
  async resetSpell(id: number, campaignId: number | null): Promise<SpellWriteResult> {
    return requestJson<SpellWriteResult>(scoped(`${BASE}/${id}/reset`, campaignId), "Failed to reset the spell", { method: "POST" });
  },

  /** GM only: a homebrew copy, hidden, in the campaign read. */
  async duplicateSpell(id: number, input: SpellDuplicateInput, campaignId: number | null): Promise<Spell> {
    const data = await requestJson<{ spell: Spell }>(scoped(`${BASE}/${id}/duplicate`, campaignId), "Failed to duplicate the spell", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return data.spell;
  },

  async deleteSpell(id: number, campaignId: number | null): Promise<void> {
    await requestJson<void>(scoped(`${BASE}/${id}`, campaignId), "Failed to delete the spell", { method: "DELETE" });
  },
};
