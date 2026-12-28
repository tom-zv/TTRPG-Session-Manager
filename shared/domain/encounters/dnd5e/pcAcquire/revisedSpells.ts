import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcClass } from "shared/DTO/pcSheets/types.js";

// XPHB p. 5 replaces spells printed in older books. These imported subclasses still name PHB spells.
const revisedOwners = new Map([
  ["Druid|Circle of Spores|TCE", "Druid"],
  ["Druid|Circle of Wildfire|TCE", "Druid"],
  ["Paladin|Oath of the Crown|SCAG", "Paladin"],
  ["Paladin|Oath of Conquest|XGE", "Paladin"],
  ["Paladin|Oath of Redemption|XGE", "Paladin"],
  ["Paladin|Oath of the Watchers|TCE", "Paladin"],
  ["Paladin|Oathbreaker|DMG", "Paladin"],
]);

export function revisedGrantClass(option: PcCatalogOptionDetail): string | undefined {
  const { kind, name, source, parent } = option;
  if (option.origin !== "imported" || parent?.origin !== "imported") return;
  if (kind === "subclass" && parent.kind === "class" && parent.source === "XPHB") {
    return revisedOwners.get(`${parent.name}|${name}|${source}`);
  }
  // Both Druids reference the same XGE feature. Only its revised owner changes the spell printing.
  if (kind === "subclassFeature" && name === "Walker in Dreams" && source === "XGE" && option.level === 14
    && parent.kind === "subclass" && parent.name === "Circle of Dreams" && parent.source === "XGE") return "Druid";
}

export function prefersRevisedGrants(option: PcCatalogOptionDetail, entry?: PcClass): boolean {
  return !!entry && (entry.origin.book === "XPHB" || entry.origin.book === "WoW")
    && entry.origin.name === revisedGrantClass(option) && entry.origin.catalogId !== undefined
    && (option.kind === "subclass" ? entry.subclass?.catalogId === option.id
      : entry.subclass?.name === "Circle of Dreams" && entry.subclass.book === "XGE");
}
