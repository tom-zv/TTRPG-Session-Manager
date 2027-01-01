import type { PcClass, PcInventoryRow, PcItemModifier } from "shared/DTO/pcSheets/types.js";
import { classPrintings } from "./pcClassPrintings.js";

// Eligibility to attune is separate from which of the wearer's spells get the bonus.
const wielders = {
  sickle: ["Druid", "Ranger"], grimoire: ["Wizard"], tool: ["Artificer"], devout: ["Cleric", "Paladin"],
  vial: ["Sorcerer"], drum: ["Bard"], concertina: ["Bard"], rod: ["Warlock"],
};
export type PcCastingItem = keyof typeof wielders;

/** Only the unedited catalog item can narrow a bonus. Never infer it from an inventory label. */
const castingItems = new Map<string, PcCastingItem>([
  ["named:reveler's concertina|tce", "concertina"],
  // AU pp. 130, 133. All three evolve from the +1 Rod. The imported effect keeps its original amount.
  ["named:vigilant rod of the honed mind|au", "rod"],
  ["named:psionic rod of the honed mind|au", "rod"],
  ["named:tranquil rod of the honed mind|au", "rod"],
]);
for (const rank of [1, 2, 3]) {
  for (const [key, kind] of [
    ["moon sickle|tce", "sickle"], ["arcane grimoire|tce", "grimoire"], ["all-purpose tool|tce", "tool"],
    ["amulet of the devout|tce", "devout"], ["bloodwell vial|tce", "vial"], ["rhythm-maker's drum|tce", "drum"],
    ["rod of the pact keeper|xdmg", "rod"], ["rod of the pact keeper|dmg", "rod"],
  ] as const) castingItems.set(`named:+${rank} ${key}`, kind);
}

export const pcCastingItem = (key: unknown) => typeof key === "string" ? castingItems.get(key) : undefined;

function qualifies(entry: PcClass, item: PcCastingItem) {
  const { name, book, catalogId } = entry.origin;
  if (!entry.level) return false;
  // The server's Ranger mark survives redaction. A homebrew Hunter can share both name and book.
  if (item === "sickle" && classPrintings.some(rule => rule.names.includes("Ranger") && rule.holds(entry))) return true;
  if (catalogId === undefined || !wielders[item].includes(name)) return false;
  if (name === "Artificer") return book === "EFA" || book === "TCE";
  return book === "XPHB" || book === "PHB" || (book === "WoW" && ["Druid", "Paladin", "Warlock"].includes(name));
}

export function castingItemActive(row: PcInventoryRow, classes: readonly PcClass[]) {
  const item = row.rules?.castingItem;
  return !!item && row.itemId !== undefined && !!row.copy?.attuned && !!row.equipped && classes.some(entry => qualifies(entry, item));
}

export const castingItemScope = (item?: PcCastingItem) =>
  item && item !== "devout" ? wielders[item].join(" and ") : undefined;

/** Whether the bonus of an item counts for the spells of this class. A spell from an item has no owning class. */
export const castingItemReaches = (item: PcCastingItem | undefined, caster?: PcClass): boolean =>
  !item || item === "devout" || !!caster && qualifies(caster, item);

/** One calculation for the character and for encounter suggestions. */
export const pcSpellItemDc = (modifiers: readonly PcItemModifier[], caster?: PcClass): number =>
  modifiers.reduce((dc, { effect, castingItem }) => effect.kind === "add" && effect.to === "dc" && !effect.when && typeof effect.amount === "number" && castingItemReaches(castingItem, caster) ? dc + effect.amount : dc, 0);
