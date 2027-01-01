import type { PcClass, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { classPrintings, warcraftBase } from "./pcClassPrintings.js";
import { WARCRAFT_MARK } from "./pcWarcraft/identity.js";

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

/** Saves from before the class-specific mark can still have the server's Warcraft grant. */
export function itemClass(entry: PcClass) {
  const marked = classPrintings.find(rule => rule.holds(entry));
  if (marked) return marked.names[0];
  const { applied, name, book } = entry.origin;
  if (book === "WoW" && applied?.includes(WARCRAFT_MARK + "azerothClass")) return warcraftBase(name);
}

function qualifies(entry: PcClass, item: PcCastingItem) {
  const { name, book, catalogId } = entry.origin;
  if (!entry.level) return false;
  if (name === "Artificer") return catalogId !== undefined && (book === "EFA" || book === "TCE") && wielders[item].includes(name);
  const base = itemClass(entry);
  if (base) return wielders[item].includes(base);
  // Older links and GM-edited classes can lack marks. Keep the same-name Warcraft printings only.
  return catalogId !== undefined && wielders[item].includes(name)
    && (book === "XPHB" || book === "PHB" || book === "WoW" && warcraftBase(name) === name);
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
