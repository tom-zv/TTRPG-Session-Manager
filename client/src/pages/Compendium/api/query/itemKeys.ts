import type { ItemListParams } from "shared/domain/dnd5e/item.js";
import type { ReferenceVisitKey } from "../../hooks/ReferenceVisit.js";

/**
 * Who is asking, and in which campaign: a GM and a player get different answers for the same
 * request, and so does one viewer in two campaigns. A null campaign is a GM's library read; a
 * player without a campaign reads nothing.
 */
export type ItemViewer = { userId: number; isGm: boolean; campaignId: number | null };

const viewerKey = (viewer: Pick<ItemViewer, "userId" | "isGm">) => `${viewer.userId}:${viewer.isGm ? "gm" : "player"}`;
const scopeKey = (viewer: ItemViewer) => `${viewerKey(viewer)}@${viewer.campaignId ?? "library"}`;

/** Whether a player can read the catalog at all: only within a campaign. */
export const canReadItems = (viewer: ItemViewer) => viewer.isGm || viewer.campaignId !== null;

// Item queries are scoped to the viewer (account and role) and the campaign, so one viewer never
// reads another's cache, and one campaign's answer is never drawn for another: hidden items appear
// only in a GM's entries, and visibility and ownership differ per campaign.
export const ITEM_KEYS = {
  all: ["compendium", "dnd5e", "items"] as const,
  viewer: (viewer: ItemViewer) => [...ITEM_KEYS.all, scopeKey(viewer)] as const,
  indexes: (viewer: ItemViewer) => [...ITEM_KEYS.viewer(viewer), "index"] as const,
  /** The browser's whole list for one set of filters. */
  index: (viewer: ItemViewer, params: Omit<ItemListParams, "offset" | "limit" | "campaignId">) =>
    [...ITEM_KEYS.indexes(viewer), params] as const,
  detail: (viewer: ItemViewer, id: number) => [...ITEM_KEYS.viewer(viewer), "detail", id] as const,
  memberLists: (viewer: ItemViewer) => [...ITEM_KEYS.viewer(viewer), "members"] as const,
  members: (viewer: ItemViewer, id: number) => [...ITEM_KEYS.memberLists(viewer), id] as const,
  /** The item picker's searches (inventory rows, base items), paged inside the infinite query. */
  pickers: (viewer: ItemViewer) => [...ITEM_KEYS.viewer(viewer), "picker"] as const,
  picker: (viewer: ItemViewer, params: Omit<ItemListParams, "offset" | "limit" | "campaignId">) =>
    [...ITEM_KEYS.pickers(viewer), params] as const,
  /**
   * Reads for {@item} mentions in texts (spells, sheets, item descriptions): resolve batches and
   * link previews. They belong to the documents that show them, not to the Items page, and are
   * scoped to a visit (see ReferenceVisit), so a player's return to a tab asks again.
   */
  references: (viewer: ItemViewer) => [...ITEM_KEYS.viewer(viewer), "references"] as const,
  /** One batch of canonical reference keys. */
  resolve: (viewer: ItemViewer, visit: ReferenceVisitKey, refKeys: readonly string[]) =>
    [...ITEM_KEYS.references(viewer), visit, "resolve", refKeys] as const,
  /** A link preview's item page. */
  preview: (viewer: ItemViewer, visit: ReferenceVisitKey, id: number) => [...ITEM_KEYS.references(viewer), visit, "preview", id] as const,
  /** The segment that identifies the account and role (not the campaign), for keying components and inventories. */
  viewerSegment: viewerKey,
  /** The segment that identifies viewer and campaign, for removing every other scope's item entries. */
  scopeSegment: scopeKey,
};
