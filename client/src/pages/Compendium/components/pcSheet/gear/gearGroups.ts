import { ITEM_CATEGORIES, ITEM_RARITIES, type ItemEffect, type ItemEffectRequirement, type ItemRarity } from "shared/domain/dnd5e/item.js";
import { isArmorChange, isHitChange, joinHitTexts } from "shared/domain/dnd5e/statChange.js";
import { castingItemScope } from "shared/domain/encounters/dnd5e/pcCastingItems.js";
import type { DnD5eInventoryItem } from "shared/domain/encounters/dnd5e/inventory.js";
import { wearablePower } from "shared/domain/encounters/dnd5e/artificer/itemPowers.js";
import { isArmorBase, itemRowEffects } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { pcUntrainedArmor } from "shared/domain/encounters/dnd5e/pcArmorTraining.js";
import { pcArmorWearer } from "shared/domain/encounters/dnd5e/pcVitals.js";
import type { PcSheet, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { termOptions } from "../../../api/query/libraryVocabulary.js";
import { describeEffect, effectRequirement } from "../../items/itemFormat.js";

export type GearGroupBy = "carried" | "type" | "rarity" | "flat";
export type GearSortBy = "name" | "order";
export type GearFilter = "all" | "attuned" | "attunable" | "charged";

export type GearGroup = {
  key: string;
  label: string;
  items: PcInventoryRow[];
};

export const GEAR_GROUP_LABELS: Record<GearGroupBy, string> = {
  carried: "Equipped and pack",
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

export const isCharged = (row: PcInventoryRow): boolean => Boolean(row.copy?.charges || row.chargeCapacity || row.chargeRoll);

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

const WORN_CATEGORY = /^(?:shield|(?:light|medium|heavy) armor)$/;

/** Worn or wielded makes a difference: a visible weapon, armor or shield, or an item with effects that need it. Always true while equipped, so it can be taken off. */
export const isEquippable = (row: PcInventoryRow): boolean =>
  Boolean(row.equipped || row.rules?.wizardBook || row.rules?.weapon || row.rules?.monkGear || row.rules?.effects?.some(({ requires }) => requires !== "carried") || wearablePower(row) || WORN_CATEGORY.test(row.rules?.category ?? ""));

type GearContribution = { text: string; needs: ItemEffectRequirement; overruled?: true };
export type GearContributions = {
  /** Effects counted on the sheet now, by what ends them; an overruled one adds nothing (a better armor, a manual AC). */
  active: GearContribution[];
  /** Effects (spells aside) that wait for the row to be equipped or attuned, by what they need. */
  waiting: { needs: Exclude<ItemEffectRequirement, "carried">; text: string }[];
};

/**
 * What a carried row does on the sheet, in words, from the calculated sheet's item modifiers. Only rows
 * whose item the players can see have rules, so a hidden item contributes nothing and says nothing.
 */
export function gearContributions(row: PcInventoryRow, { build, calculated }: Pick<PcSheet, "build" | "calculated">): GearContributions {
  const describe = (effect: ItemEffect) => {
    const scope = (isHitChange(effect) || effect.kind === "add" && effect.to === "dc") && castingItemScope(row.rules?.castingItem);
    return scope ? `${describeEffect(effect)} · ${scope} spells` : describeEffect(effect);
  };
  const active = calculated.itemModifiers
    .filter(modifier => modifier.rowId === row.rowId)
    .map((modifier): GearLine<GearContribution> => ({ row: ruleOf(modifier.effect), needs: effectRequirement(modifier.effect, row.rules?.requiresAttunement), text: modifier.featureId ? describeEffect(modifier.effect) : describe(modifier.effect),
      ...(modifier.overruled ? { overruled: true as const } : {}) }));
  const worn = Boolean(row.rules?.effects?.some(isArmorBase))
    || WORN_CATEGORY.test(row.rules?.category ?? "");
  const shieldBlocked = !row.equipped && row.rules?.category === "shield" && pcArmorWearer(build, [row]).untrainedShields?.has(row.rowId);
  const waiting = itemRowEffects(row).flatMap((effect): GearLine<GearContributions["waiting"][number]>[] => {
    if (effect.kind === "spell") return [];
    const line = { row: ruleOf(effect) }, needs = effectRequirement(effect, row.rules?.requiresAttunement);
    if (row.rules?.castingItem && !row.equipped && (isHitChange(effect) || effect.kind === "add" && effect.to === "dc")) {
      return [{ ...line, needs: "equipped", text: describe(effect) }];
    }
    // Attunement alone does not put armor on.
    if (isArmorChange(effect) && worn && !row.equipped) {
      return shieldBlocked ? [] : [{ ...line, needs: "equipped", text: describeEffect(effect) }];
    }
    if (needs === "equipped" && !row.equipped) return [{ ...line, needs, text: describeEffect(effect) }];
    if (needs === "attuned" && !row.copy?.attuned) return [{ ...line, needs, text: describe(effect) }];
    return [];
  });
  const waits = joined(waiting);
  if (shieldBlocked) waits.push({ needs: "equipped", text: "No AC bonus without Shield training" });
  if (!row.equipped && worn && pcUntrainedArmor(build, [{ ...row, equipped: true }])) {
    waits.push({ needs: "equipped", text: "No spellcasting, Disadvantage on Strength and Dexterity D20 Tests" });
  }
  return { active: joined(active), waiting: waits };
}

type GearLine<Line> = Line & { row: Omit<ItemEffect, "requires"> };
/** What needs it is a part of its own, since an item can have a default. */
const ruleOf = ({ requires: _requires, ...rule }: ItemEffect): Omit<ItemEffect, "requires"> => rule;
const joined = <Line extends { text: string }>(lines: readonly GearLine<Line>[]) => joinHitTexts(lines).map(({ row: _row, ...line }) => line);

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

const rowCategory = (row: PcInventoryRow) => row.item?.category ?? (row.itemId === undefined ? row.category : undefined);

function typeBucketFor(row: PcInventoryRow): TypeBucketKey {
  const category = rowCategory(row)?.toLowerCase();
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

/**
 * Rows in groups. `categoryLabel` names a registered item category (the vocabulary): a row whose
 * category has no group of its own goes under that label, after the built-in groups, rather than
 * under "Custom & unclassified".
 */
export function groupGearRows(
  items: readonly PcInventoryRow[],
  groupBy: GearGroupBy,
  sortBy: GearSortBy,
  categoryLabel: (category: string) => string | undefined = () => undefined,
): GearGroup[] {
  if (items.length === 0) return [];
  if (groupBy === "flat") {
    return [{ key: "all", label: "", items: sortRows(items, sortBy) }];
  }
  if (groupBy === "carried") {
    return [
      { key: "equipped", label: "Equipped", items: sortRows(items.filter(row => row.equipped), sortBy) },
      { key: "pack", label: "Pack", items: sortRows(items.filter(row => !row.equipped), sortBy) },
    ].filter(group => group.items.length > 0);
  }
  const buckets = new Map<string, PcInventoryRow[]>();
  const termGroups = new Map<string, string>();
  const bucketOf = (row: PcInventoryRow): string => {
    const bucket = typeBucketFor(row);
    const category = rowCategory(row);
    const label = bucket === "custom" && category ? categoryLabel(category) : undefined;
    if (label === undefined) return bucket;
    const key = `term:${category!.toLowerCase()}`;
    termGroups.set(key, label);
    return key;
  };
  for (const row of items) {
    const key = groupBy === "type" ? bucketOf(row) : rarityBucketFor(row);
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  const groups: GearGroup[] = [];
  const order = groupBy === "type"
    ? [
      ...TYPE_BUCKET_ORDER.filter(bucket => bucket.key !== "custom"),
      ...[...termGroups].map(([key, label]) => ({ key, label })).sort((left, right) => left.label.localeCompare(right.label)),
      ...TYPE_BUCKET_ORDER.filter(bucket => bucket.key === "custom"),
    ]
    : RARITY_BUCKET_ORDER;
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
    // The server keeps a row's flag when a write leaves it out; sending it keeps an equip change in the same list.
    ...(row.equipped !== undefined ? { equipped: row.equipped } : {}),
  }));
}

const ACCEPTED: Record<"itemCategory" | "itemRarity", readonly string[]> = { itemCategory: ITEM_CATEGORIES, itemRarity: ITEM_RARITIES };

/**
 * A custom row's category or rarity choices, with the vocabulary's labels. A carried row's validator
 * (`inventory.ts`) accepts only the built-in codes, so a term the GM added is not offered here.
 */
export const customRowOptions = (kind: "itemCategory" | "itemRarity"): { value: string; label: string }[] =>
  termOptions(kind).filter(option => ACCEPTED[kind].includes(option.value));
