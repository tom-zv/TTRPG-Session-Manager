import type { ItemRarity } from "shared/domain/dnd5e/item.js";
import type { DnD5eInventoryItem } from "shared/domain/encounters/dnd5e/inventory.js";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";

export type GearGroupBy = "type" | "rarity" | "flat";
export type GearSortBy = "name" | "order";
export type GearFilter = "all" | "attuned" | "attunable" | "charged";

export type GearGroup = {
  key: string;
  label: string;
  items: PcInventoryRow[];
};

export const GEAR_GROUP_LABELS: Record<GearGroupBy, string> = {
  type: "By type",
  rarity: "By rarity",
  flat: "Ungrouped",
};

export const GEAR_SORT_LABELS: Record<GearSortBy, string> = {
  name: "A–Z",
  order: "Inventory order",
};

export const GEAR_FILTER_LABELS: Record<GearFilter, string> = {
  all: "All items",
  attuned: "Attuned",
  attunable: "Attunable",
  charged: "Charged",
};

export const isCharged = (row: PcInventoryRow): boolean => Boolean(row.copy?.charges || row.chargeCapacity);

export const chargeCapacity = (row: PcInventoryRow): number => row.copy?.charges?.max ?? row.chargeCapacity ?? 0;

/**
 * Explicit attunement eligibility only:
 * - visible catalog items whose server rule carries `attunement` (`requires_attunement = 1` or optional), or
 * - custom unlinked items marked `requiresAttunement` (or carrying a legacy `customAttunement` identity).
 * Redacted links and plain custom items without an explicit signal return false.
 */
export const isAttunable = (row: PcInventoryRow): boolean =>
  Boolean(row.attunement || (row.itemId === undefined && (row.requiresAttunement || row.copy?.customAttunement)));

/** Whether the row carries server-owned per-copy state (attuned, charges, customAttunement). */
export const isTrackedCopy = (row: PcInventoryRow): boolean => row.copy !== undefined;

const STACKABLE_CATEGORIES = new Set(["potion", "scroll", "ammunition"]);

export type QuantityControlMode = "stepper" | "pill" | "none";

/**
 * Decides how much inline quantity UI an editable, untracked row warrants:
 * - `stepper` (− / qty / +) when quantity > 1
 * - `pill` (compact clickable ×1) when quantity === 1 on stackable consumables/ammo (potion, scroll, ammunition)
 * - `none` when quantity === 1 on ordinary equipment (still editable via ⋮ → Edit item)
 */
export function quantityControlMode(row: PcInventoryRow): QuantityControlMode {
  if (row.quantity > 1) return "stepper";
  const category = (row.item?.category ?? (row.itemId === undefined ? row.category : undefined))?.toLowerCase();
  return category && STACKABLE_CATEGORIES.has(category) ? "pill" : "none";
}

export function matchesGearFilter(row: PcInventoryRow, filter: GearFilter): boolean {
  switch (filter) {
    case "all": return true;
    case "attuned": return Boolean(row.copy?.attuned);
    case "attunable": return isAttunable(row) || Boolean(row.copy?.attuned);
    case "charged": return isCharged(row);
  }
}

export function matchesGearSearch(row: PcInventoryRow, needle: string): boolean {
  if (!needle) return true;
  const category = row.item?.category ?? (row.itemId === undefined ? row.category : undefined);
  const rarity = row.item?.rarity ?? (row.itemId === undefined ? row.rarity : undefined);
  const hay = [
    row.name,
    row.notes,
    row.item?.name,
    category ?? undefined,
    rarity && rarity !== "none" ? rarity : undefined,
  ];
  return hay.some(part => part?.toLocaleLowerCase().includes(needle));
}

type TypeBucketKey =
  | "weapons"
  | "armor"
  | "magic"
  | "consumables"
  | "gear"
  | "treasure"
  | "custom";

const TYPE_BUCKET_ORDER: readonly { key: TypeBucketKey; label: string }[] = [
  { key: "weapons", label: "Weapons & ammo" },
  { key: "armor", label: "Armor & shields" },
  { key: "magic", label: "Magic & wondrous" },
  { key: "consumables", label: "Consumables" },
  { key: "gear", label: "Tools & gear" },
  { key: "treasure", label: "Treasure & transport" },
  { key: "custom", label: "Custom & unclassified" },
];

function typeBucketFor(row: PcInventoryRow): TypeBucketKey {
  const category = (row.item?.category ?? (row.itemId === undefined ? row.category : undefined))?.toLowerCase();
  if (!category) return "custom";
  switch (category) {
    case "melee weapon":
    case "ranged weapon":
    case "ammunition":
      return "weapons";
    case "light armor":
    case "medium armor":
    case "heavy armor":
    case "shield":
      return "armor";
    case "wondrous item":
    case "ring":
    case "rod":
    case "staff":
    case "wand":
      return "magic";
    case "potion":
    case "scroll":
      return "consumables";
    case "gear":
    case "tool":
      return "gear";
    case "treasure":
    case "mount":
    case "vehicle":
      return "treasure";
    default:
      return "custom";
  }
}

type RarityBucketKey =
  | "artifact"
  | "legendary"
  | "very rare"
  | "rare"
  | "uncommon"
  | "common"
  | "magic-other"
  | "none"
  | "unclassified";

const RARITY_BUCKET_ORDER: readonly { key: RarityBucketKey; label: string }[] = [
  { key: "artifact", label: "Artifact" },
  { key: "legendary", label: "Legendary" },
  { key: "very rare", label: "Very rare" },
  { key: "rare", label: "Rare" },
  { key: "uncommon", label: "Uncommon" },
  { key: "common", label: "Common" },
  { key: "magic-other", label: "Magic (varies)" },
  { key: "none", label: "Mundane" },
  { key: "unclassified", label: "Custom & unclassified" },
];

function rarityBucketFor(row: PcInventoryRow): RarityBucketKey {
  const rarity: ItemRarity | undefined = row.item?.rarity ?? (row.itemId === undefined ? row.rarity : undefined);
  if (!rarity || rarity === "unknown") return "unclassified";
  if (rarity === "varies" || rarity === "unknown (magic)") return "magic-other";
  // A rarity the GM added has no bucket of its own.
  return RARITY_BUCKET_ORDER.some(bucket => bucket.key === rarity) ? rarity as RarityBucketKey : "unclassified";
}

function sortRows(items: readonly PcInventoryRow[], sortBy: GearSortBy): PcInventoryRow[] {
  if (sortBy === "order") return [...items];
  return [...items].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.rowId.localeCompare(b.rowId),
  );
}

export function groupGearRows(
  items: readonly PcInventoryRow[],
  groupBy: GearGroupBy,
  sortBy: GearSortBy,
): GearGroup[] {
  if (items.length === 0) return [];
  if (groupBy === "flat") {
    return [{ key: "all", label: "", items: sortRows(items, sortBy) }];
  }
  const buckets = new Map<string, PcInventoryRow[]>();
  const order = groupBy === "type" ? TYPE_BUCKET_ORDER : RARITY_BUCKET_ORDER;
  for (const row of items) {
    const key = groupBy === "type" ? typeBucketFor(row) : rarityBucketFor(row);
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  const groups: GearGroup[] = [];
  for (const { key, label } of order) {
    const list = buckets.get(key);
    if (list && list.length > 0) {
      groups.push({ key, label, items: sortRows(list, sortBy) });
    }
  }
  return groups;
}

/** Converts projected sheet rows to the wire format expected by PUT /inventory, preserving row IDs and custom metadata. */
export function toInventoryItems(items: readonly DnD5eInventoryItem[]): DnD5eInventoryItem[] {
  return items.map(row => ({
    rowId: row.rowId,
    name: row.name,
    quantity: row.quantity,
    ...(row.notes !== undefined && row.notes.trim() !== "" ? { notes: row.notes } : {}),
    ...(row.itemId !== undefined ? { itemId: row.itemId } : {}),
    ...(row.itemId === undefined && row.category !== undefined ? { category: row.category } : {}),
    ...(row.itemId === undefined && row.rarity !== undefined ? { rarity: row.rarity } : {}),
    ...(row.itemId === undefined && row.requiresAttunement ? { requiresAttunement: true } : {}),
    ...(row.itemId === undefined && row.chargeCapacity !== undefined ? { chargeCapacity: row.chargeCapacity } : {}),
  }));
}
