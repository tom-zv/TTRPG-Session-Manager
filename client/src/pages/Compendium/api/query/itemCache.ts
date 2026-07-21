import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { Item, ItemListResult, ItemMembersResult, ItemSummary } from "shared/domain/dnd5e/item.js";
import { INVENTORY_KEYS } from "./inventoryKeys.js";
import { ITEM_KEYS, type ItemViewer } from "./itemKeys.js";
import { PC_SHEET_KEYS } from "./pcSheetKeys.js";

export type ItemMutationScope = {
  viewer: ItemViewer;
  /** The viewer's browser is still mounted, even if another tab is showing. */
  isCurrent: () => boolean;
  /** Whether the originating campaign is still selected. */
  isCampaignCurrent?: () => boolean;
};

type IndexData = ItemListResult;
type MembersData = InfiniteData<ItemMembersResult | null, number>;

export const itemToSummary = (item: Item): ItemSummary => ({
  id: item.id,
  kind: item.kind,
  origin: item.origin,
  name: item.name,
  source: item.source,
  category: item.category,
  rarity: item.rarity,
  requiresAttunement: item.requiresAttunement,
  attunementNote: item.attunementNote,
  valueCp: item.valueCp,
  weightLb: item.weightLb,
  aliases: item.aliases,
  family: item.family,
  base: item.base,
  ...(item.gm
    ? {
      gm: {
        hidden: item.gm.hidden,
        hiddenByFamily: item.gm.hiddenByFamily,
        ...(item.gm.campaignIds !== undefined ? { campaignIds: item.gm.campaignIds } : {}),
      },
    }
    : {}),
});

/**
 * Whether a write to this item changes what another campaign reads: it is in every campaign, or
 * listed for more than one. Such writes also refresh the other campaigns' cached reads.
 */
export const reachesOtherCampaigns = (campaignIds: readonly number[] | null | undefined): boolean =>
  campaignIds === null || campaignIds === undefined || campaignIds.length > 1;

const mapIndexes = (queryClient: QueryClient, viewer: ItemViewer, map: (page: ItemListResult) => ItemListResult) =>
  queryClient.setQueriesData<IndexData>({ queryKey: ITEM_KEYS.indexes(viewer) }, old =>
    old ? map(old) : old);

const mapMembers = (queryClient: QueryClient, viewer: ItemViewer, map: (page: ItemMembersResult) => ItemMembersResult) =>
  queryClient.setQueriesData<MembersData>({ queryKey: ITEM_KEYS.memberLists(viewer) }, old =>
    old ? { ...old, pages: old.pages.map(page => (page ? map(page) : page)) } : old);

/**
 * Lists are filtered, sorted and counted on the server, so a saved item cannot be placed in
 * them here. Older reads are cancelled, the rows already listed show the saved values at once, and
 * the lists are then refetched for their order, totals and filter choices. Lists that were never
 * loaded stay absent rather than being seeded with one item.
 */
function refreshLists(queryClient: QueryClient, viewer: ItemViewer, exceptDetailId: number) {
  void queryClient.invalidateQueries({ queryKey: ITEM_KEYS.indexes(viewer) });
  void queryClient.invalidateQueries({ queryKey: ITEM_KEYS.memberLists(viewer) });
  void queryClient.invalidateQueries({ queryKey: ITEM_KEYS.pickers(viewer) });
  // Text references resolve by name and visibility, which an edit, hide or delete can change; their
  // previews show the item's page.
  void queryClient.invalidateQueries({ queryKey: ITEM_KEYS.references(viewer) });
  // Other pages name this item (a specific's family or base); a family's visibility reaches its specifics.
  void queryClient.invalidateQueries({
    queryKey: [...ITEM_KEYS.viewer(viewer), "detail"],
    predicate: query => query.queryKey[query.queryKey.length - 1] !== exceptDetailId,
  });
}

/**
 * PC sheets this viewer reads that show a catalog entry: carried rows name and link items (with
 * their charge capacity) and spell choices link catalog spells. The originating campaign's sheets
 * always, and this account's other campaigns' sheets when the entry reaches them.
 */
export const pcSheetsReachedBy = (viewer: ItemViewer, shared: boolean) => {
  const source = ITEM_KEYS.scopeSegment(viewer);
  const account = `${ITEM_KEYS.viewerSegment(viewer)}@`;
  return {
    queryKey: PC_SHEET_KEYS.all,
    predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => {
      const segment = queryKey[PC_SHEET_KEYS.all.length];
      return segment === source || (shared && typeof segment === "string" && segment.startsWith(account));
    },
  };
};

async function cancelReads(queryClient: QueryClient, viewer: ItemViewer) {
  await queryClient.cancelQueries({ queryKey: ITEM_KEYS.viewer(viewer) });
}

async function refreshRelatedReads(queryClient: QueryClient, scope: ItemMutationScope, shared: boolean) {
  const { viewer, isCurrent, isCampaignCurrent } = scope;
  const segmentIndex = ITEM_KEYS.all.length;
  const account = `${ITEM_KEYS.viewerSegment(viewer)}@`;
  const source = ITEM_KEYS.scopeSegment(viewer);
  const items = {
    queryKey: ITEM_KEYS.all,
    predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => {
      const segment = queryKey[segmentIndex];
      return segment === source ? isCampaignCurrent?.() === false
        : shared && typeof segment === "string" && segment.startsWith(account);
    },
  };
  const inventory = {
    queryKey: INVENTORY_KEYS.viewer(viewer),
    predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => shared || INVENTORY_KEYS.campaignOf(queryKey) === viewer.campaignId,
  };
  const sheets = pcSheetsReachedBy(viewer, shared);
  await Promise.all([queryClient.cancelQueries(items), queryClient.cancelQueries(inventory), queryClient.cancelQueries(sheets)]);
  if (!isCurrent()) return;
  void queryClient.invalidateQueries(items);
  void queryClient.invalidateQueries(inventory);
  void queryClient.invalidateQueries(sheets);
}

/**
 * Stores the server's answer in the originating campaign, then refreshes related campaign
 * projections. When writes to the item overlapped, the detail is re-read instead of stored, since
 * an older answer could restore an item a later write removed from this campaign.
 */
export async function reconcileItemWrite(
  queryClient: QueryClient,
  scope: ItemMutationScope,
  result: { id: number; item: Item | null; shared: boolean },
  hasOverlap?: () => boolean,
): Promise<void> {
  const { viewer, isCurrent, isCampaignCurrent } = scope;
  const { id, item, shared } = result;
  if (!isCurrent()) return;
  await cancelReads(queryClient, viewer);
  if (!isCurrent()) return;
  if (isCampaignCurrent?.() === false) return refreshRelatedReads(queryClient, scope, shared);

  const detail = ITEM_KEYS.detail(viewer, id);
  if (hasOverlap?.()) {
    // Reset cached data too: Back can reopen an inactive detail after its campaign lost the item.
    void queryClient.resetQueries({ queryKey: detail, exact: true });
  } else if (item) {
    queryClient.setQueryData<Item | null>(detail, item);
    const summary = itemToSummary(item);
    mapIndexes(queryClient, viewer, page => ({
      ...page,
      items: page.items.map(row => row.id === id ? summary : row),
    }));
    mapMembers(queryClient, viewer, page => ({
      ...page,
      members: page.members.map(member => member.item.id === id ? { ...member, item: summary } : member),
    }));
  } else {
    mapIndexes(queryClient, viewer, page => {
      const items = page.items.filter(row => row.id !== id);
      return { ...page, items, total: page.total - (page.items.length - items.length) };
    });
    mapMembers(queryClient, viewer, page => {
      const members = page.members.filter(member => member.item.id !== id);
      return { ...page, members, total: page.total - (page.members.length - members.length) };
    });
    queryClient.removeQueries({ queryKey: detail });
    queryClient.removeQueries({ queryKey: ITEM_KEYS.members(viewer, id) });
  }
  refreshLists(queryClient, viewer, id);
  await refreshRelatedReads(queryClient, scope, shared);
}

/**
 * Drops every other viewer's and every other campaign's item entries, after an account, role or
 * campaign change: a return to a campaign reads its visibility again.
 */
export function forgetOtherViewers(queryClient: QueryClient, viewer: ItemViewer): void {
  const segment = ITEM_KEYS.scopeSegment(viewer);
  queryClient.removeQueries({
    queryKey: ITEM_KEYS.all,
    predicate: query => query.queryKey[ITEM_KEYS.all.length] !== segment,
  });
}
