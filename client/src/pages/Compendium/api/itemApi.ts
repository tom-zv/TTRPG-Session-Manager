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
  ItemVisibilityInput,
  ItemWriteResult,
} from "shared/domain/dnd5e/item.js";
import type { RecordUsage } from "shared/domain/dnd5e/references.js";
import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";
import { writeFailure } from "src/api/writeFailure.js";

// The D&D 5e item catalog (/api/dnd5e/items). Every route needs a signed-in user and reads in the
// campaign it names (a player must name one; a GM without one reads the shared library). The
// server answers each viewer with what they may see there, and a hidden item reads like a missing one.

const BASE = "/api/dnd5e/items";

/** The campaign of a read or write, as every item route takes it. */
const scoped = (path: string, campaignId: number | null, search = "") => {
  const params = new URLSearchParams(search);
  if (campaignId !== null) params.set("campaignId", String(campaignId));
  const text = params.toString();
  return `${path}${text ? `?${text}` : ""}`;
};

async function request(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { method: "GET", ...init, headers: authenticatedJsonHeaders(), credentials: "include" });
}

async function failWith(response: Response, failure: string): Promise<never> {
  throw await writeFailure(response, failure);
}

async function itemFrom(response: Response, failure: string): Promise<Item> {
  if (!response.ok) return failWith(response, failure);
  const data = (await response.json()) as { item: Item };
  return data.item;
}

/** The query string the server reads: one key per selected value, so a source keeps its commas. */
export function itemListSearch(params: ItemListParams): string {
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
  async list(params: ItemListParams, campaignId: number | null, signal?: AbortSignal): Promise<ItemListResult> {
    const response = await request(`${BASE}${itemListSearch(withCampaign(params, campaignId))}`, { signal });
    if (!response.ok) return failWith(response, "Failed to load items");
    return (await response.json()) as ItemListResult;
  },

  /** The item, or null when it is not available to this viewer in the campaign (hidden, deleted, another campaign's or missing). */
  async get(id: number, campaignId: number | null, signal?: AbortSignal): Promise<Item | null> {
    const response = await request(scoped(`${BASE}/${id}`, campaignId), { signal });
    if (response.status === 404) return null;
    return itemFrom(response, "Failed to load the item");
  },

  /** A page of a family's specifics, a group's members or a pack's contents; null when unavailable. */
  async members(
    id: number,
    page: { offset: number; limit: number },
    campaignId: number | null,
    signal?: AbortSignal,
  ): Promise<ItemMembersResult | null> {
    const response = await request(scoped(`${BASE}/${id}/members`, campaignId, `offset=${page.offset}&limit=${page.limit}`), { signal });
    if (response.status === 404) return null;
    if (!response.ok) return failWith(response, "Failed to load related items");
    return (await response.json()) as ItemMembersResult;
  },

  /** One visible summary or null per reference, in order (at most ITEM_RESOLVE_LIMIT per call). */
  async resolve(refs: ItemRef[], campaignId: number | null, signal?: AbortSignal): Promise<ItemResolveResult> {
    const response = await request(scoped(`${BASE}/resolve`, campaignId), { method: "POST", body: JSON.stringify({ refs }), signal });
    if (!response.ok) return failWith(response, "Failed to look up items");
    return (await response.json()) as ItemResolveResult;
  },

  /**
   * Created in `campaignId`, in the campaigns `placement` lists (or every one); answered as that campaign
   * sees it. With `derivedFromId` (a "Duplicate as homebrew" draft) the same body goes to that item's
   * duplicate endpoint, which records where the copy came from (ItemDuplicateRequest).
   */
  async create(input: ItemInput, placement: CompendiumPlacement, campaignId: number | null, derivedFromId?: number): Promise<Item> {
    const body: ItemCreateRequest = { ...input, placement };
    const url = derivedFromId === undefined ? BASE : `${BASE}/${derivedFromId}/duplicate`;
    const response = await request(scoped(url, campaignId), { method: "POST", body: JSON.stringify(body) });
    return itemFrom(response, "Failed to create the item");
  },

  /** The saved item, and `renamed` (counts per family) when its name or source changed and the references were repaired. */
  async update(id: number, input: ItemInput, campaignId: number | null): Promise<ItemWriteResult> {
    const response = await request(scoped(`${BASE}/${id}`, campaignId), { method: "PUT", body: JSON.stringify(input) });
    if (!response.ok) return failWith(response, "Failed to save the item");
    return (await response.json()) as ItemWriteResult;
  },

  async setVisibility(id: number, change: ItemVisibilityInput, campaignId: number | null): Promise<Item> {
    const response = await request(scoped(`${BASE}/${id}/visibility`, campaignId), { method: "PUT", body: JSON.stringify(change) });
    return itemFrom(response, "Failed to change the item's visibility");
  },

  /** Every campaign (null) or only the listed ones; null answer: `campaignId` no longer has the item. */
  async setCampaigns(id: number, campaignIds: CompendiumCampaigns, campaignId: number | null): Promise<Item | null> {
    const response = await request(scoped(`${BASE}/${id}/campaigns`, campaignId), { method: "PUT", body: JSON.stringify({ campaignIds }) });
    if (!response.ok) return failWith(response, "Failed to change the item's campaigns");
    return ((await response.json()) as ItemCampaignsResult).item;
  },

  /** GM only: the upstream version as the PUT body takes it; fails for a homebrew item. */
  async getOfficial(id: number, campaignId: number | null, signal?: AbortSignal): Promise<ItemInput> {
    const response = await request(scoped(`${BASE}/${id}/official`, campaignId), { signal });
    if (!response.ok) return failWith(response, "Failed to load the official item");
    return ((await response.json()) as ItemOfficialResult).official;
  },

  /** GM only: restores the official version and clears the edited mark; `renamed` as in `update`. */
  async reset(id: number, campaignId: number | null): Promise<ItemWriteResult> {
    const response = await request(scoped(`${BASE}/${id}/reset`, campaignId), { method: "POST" });
    if (!response.ok) return failWith(response, "Failed to reset the item");
    return (await response.json()) as ItemWriteResult;
  },

  /** GM only: the records in the campaign that use the item. */
  async usage(id: number, campaignId: number | null, signal?: AbortSignal): Promise<RecordUsage> {
    const response = await request(scoped(`${BASE}/${id}/usage`, campaignId), { signal });
    if (!response.ok) return failWith(response, "Failed to load what uses the item");
    return (await response.json()) as RecordUsage;
  },

  /** GM only: a homebrew copy of any item, hidden, listed for the campaign read. */
  async duplicate(id: number, input: ItemDuplicateInput, campaignId: number | null): Promise<Item> {
    const response = await request(scoped(`${BASE}/${id}/duplicate`, campaignId), { method: "POST", body: JSON.stringify(input) });
    return itemFrom(response, "Failed to duplicate the item");
  },

  async remove(id: number, campaignId: number | null): Promise<void> {
    const response = await request(scoped(`${BASE}/${id}`, campaignId), { method: "DELETE" });
    if (!response.ok) await failWith(response, "Failed to delete the item");
  },
};
