import type { CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type { CompendiumCampaigns } from "shared/domain/compendiumScope.js";
import type {
  Item,
  ItemCampaignsResult,
  ItemCreateRequest,
  ItemDuplicateInput,
  ItemInput,
  ItemListParams,
  ItemListResult,
  ItemMembersResult,
  ItemOfficialResult,
  ItemRef,
  ItemResolveResult,
  ItemRow,
  ItemVisibilityInput,
  ItemWriteResult,
} from "shared/domain/dnd5e/item.js";
import type { RecordUsage } from "shared/domain/dnd5e/references.js";
import { inCampaign, requestJson, send } from "src/api/request.js";
import { writeFailure } from "src/api/writeFailure.js";

// The D&D 5e item catalog (/api/dnd5e/items). Every route needs a signed-in user and reads in the
// campaign it names (a player must name one; a GM without one reads the shared library). The
// server answers each viewer with what they may see there, and a hidden item reads like a missing one.

const BASE = "/api/dnd5e/items";

/** A request whose failures keep the server's validation issues (`WriteValidationError`). */
const call = <T>(url: string, failure: string, init?: RequestInit) => requestJson<T>(url, failure, init, writeFailure);

/** The query string the server reads: one key per selected value, so a source keeps its commas. */
function itemListSearch(params: ItemListParams): string {
  const search = new URLSearchParams();
  if (params.campaignId !== undefined) search.set("campaignId", String(params.campaignId));
  if (params.q) search.set("q", params.q);
  for (const key of ["kinds", "categories", "origins", "rarities", "sources"] as const) {
    params[key]?.forEach(value => search.append(key, value));
  }
  if (params.attunement !== undefined) search.set("attunement", String(params.attunement));
  if (params.specifics !== undefined) search.set("specifics", String(params.specifics));
  if (params.offset !== undefined) search.set("offset", String(params.offset));
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  const text = search.toString();
  return text ? `?${text}` : "";
}

const withCampaign = (params: ItemListParams, campaignId: number | null): ItemListParams =>
  (campaignId === null ? params : { ...params, campaignId });

export const ItemApi = {
  list(params: ItemListParams, campaignId: number | null, signal?: AbortSignal): Promise<ItemListResult> {
    return call(`${BASE}${itemListSearch(withCampaign(params, campaignId))}`, "Failed to load items", { signal });
  },

  /** The Compendium list. The picker needs more of each item and uses `list`. */
  rows(params: ItemListParams, campaignId: number | null, signal?: AbortSignal): Promise<ItemListResult<ItemRow>> {
    return call(`${BASE}/rows${itemListSearch(withCampaign(params, campaignId))}`, "Failed to load items", { signal });
  },

  /** The item, or null when it is not available to this viewer in the campaign (hidden, deleted, another campaign's or missing). */
  async get(id: number, campaignId: number | null, signal?: AbortSignal): Promise<Item | null> {
    const response = await send(inCampaign(`${BASE}/${id}`, campaignId), { signal });
    if (response.status === 404) return null;
    if (!response.ok) throw await writeFailure(response, "Failed to load the item");
    return ((await response.json()) as { item: Item }).item;
  },

  /** A page of a family's specifics, a group's members or a pack's contents; null when unavailable. */
  async members(
    id: number,
    page: { offset: number; limit: number },
    campaignId: number | null,
    signal?: AbortSignal,
  ): Promise<ItemMembersResult | null> {
    const response = await send(inCampaign(`${BASE}/${id}/members?offset=${page.offset}&limit=${page.limit}`, campaignId), { signal });
    if (response.status === 404) return null;
    if (!response.ok) throw await writeFailure(response, "Failed to load related items");
    return (await response.json()) as ItemMembersResult;
  },

  /** One visible summary or null per reference, in order (at most ITEM_RESOLVE_LIMIT per call). */
  resolve(refs: ItemRef[], campaignId: number | null, signal?: AbortSignal): Promise<ItemResolveResult> {
    return call(inCampaign(`${BASE}/resolve`, campaignId), "Failed to look up items", { method: "POST", body: JSON.stringify({ refs }), signal });
  },

  /**
   * Created in `campaignId`, in the campaigns `placement` lists (or every one); answered as that campaign
   * sees it. With `derivedFromId` (a "Duplicate as homebrew" draft) the same body goes to that item's
   * duplicate endpoint, which records where the copy came from (ItemDuplicateRequest).
   */
  async create(input: ItemInput, placement: CompendiumPlacement, campaignId: number | null, derivedFromId?: number): Promise<Item> {
    const body: ItemCreateRequest = { ...input, placement };
    const url = derivedFromId === undefined ? BASE : `${BASE}/${derivedFromId}/duplicate`;
    const data = await call<{ item: Item }>(inCampaign(url, campaignId), "Failed to create the item", { method: "POST", body: JSON.stringify(body) });
    return data.item;
  },

  /** The saved item, and `renamed` (counts per family) when its name or source changed and the references were repaired. */
  update(id: number, input: ItemInput, campaignId: number | null): Promise<ItemWriteResult> {
    return call(inCampaign(`${BASE}/${id}`, campaignId), "Failed to save the item", { method: "PUT", body: JSON.stringify(input) });
  },

  async setVisibility(id: number, change: ItemVisibilityInput, campaignId: number | null): Promise<Item> {
    const data = await call<{ item: Item }>(inCampaign(`${BASE}/${id}/visibility`, campaignId), "Failed to change the item's visibility", {
      method: "PUT", body: JSON.stringify(change),
    });
    return data.item;
  },

  /** Every campaign (null) or only the listed ones; null answer: `campaignId` no longer has the item. */
  async setCampaigns(id: number, campaignIds: CompendiumCampaigns, campaignId: number | null): Promise<Item | null> {
    const data = await call<ItemCampaignsResult>(inCampaign(`${BASE}/${id}/campaigns`, campaignId), "Failed to change the item's campaigns", {
      method: "PUT", body: JSON.stringify({ campaignIds }),
    });
    return data.item;
  },

  /** GM only: the upstream version as the PUT body takes it; fails for a homebrew item. */
  async getOfficial(id: number, campaignId: number | null, signal?: AbortSignal): Promise<ItemInput> {
    const data = await call<ItemOfficialResult>(inCampaign(`${BASE}/${id}/official`, campaignId), "Failed to load the official item", { signal });
    return data.official;
  },

  /** GM only: restores the official version and clears the edited mark; `renamed` as in `update`. */
  reset(id: number, campaignId: number | null): Promise<ItemWriteResult> {
    return call(inCampaign(`${BASE}/${id}/reset`, campaignId), "Failed to reset the item", { method: "POST" });
  },

  /** GM only: the records in the campaign that use the item. */
  usage(id: number, campaignId: number | null, signal?: AbortSignal): Promise<RecordUsage> {
    return call(inCampaign(`${BASE}/${id}/usage`, campaignId), "Failed to load what uses the item", { signal });
  },

  /** GM only: a homebrew copy of any item, hidden, listed for the campaign read. */
  async duplicate(id: number, input: ItemDuplicateInput, campaignId: number | null): Promise<Item> {
    const data = await call<{ item: Item }>(inCampaign(`${BASE}/${id}/duplicate`, campaignId), "Failed to duplicate the item", {
      method: "POST", body: JSON.stringify(input),
    });
    return data.item;
  },

  async remove(id: number, campaignId: number | null): Promise<void> {
    await call<void>(inCampaign(`${BASE}/${id}`, campaignId), "Failed to delete the item", { method: "DELETE" });
  },
};
