import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcClass } from "shared/DTO/pcSheets/types.js";

// XPHB p. 5 replaces spells printed in older books. These imported subclasses still name PHB spells.
const revisedOwners = new Map([
  ["Ranger|Gloom Stalker|XGE", "Ranger"],
  ["Ranger|Horizon Walker|XGE", "Ranger"],
  ["Ranger|Monster Slayer|XGE", "Ranger"],
  ["Ranger|Fey Wanderer|TCE", "Ranger"],
  ["Ranger|Swarmkeeper|TCE", "Ranger"],
  ["Ranger|Drakewarden|FTD", "Ranger"],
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
  if (option.inheritedFeySpells) return "Ranger";
  if (option.origin !== "imported") return;
  // TCE shares one row with the older progression, whose parent isn't in the default catalog.
  if (kind === "subclassFeature" && name === "Misty Wanderer" && source === "TCE" && option.level === 15
    && (!parent || (parent.kind === "subclass" && parent.name === "Fey Wanderer" && parent.source === "TCE"))) return "Ranger";
  if (parent?.origin !== "imported") return;
  if (kind === "subclass" && parent.kind === "class" && parent.source === "XPHB") {
    return revisedOwners.get(`${parent.name}|${name}|${source}`);
  }
  // Both Druids reference the same XGE feature. Only its revised owner changes the spell printing.
  if (kind === "subclassFeature" && name === "Walker in Dreams" && source === "XGE" && option.level === 14
    && parent.kind === "subclass" && parent.name === "Circle of Dreams" && parent.source === "XGE") return "Druid";
}

export function prefersRevisedGrants(option: PcCatalogOptionDetail, entry?: PcClass): boolean {
  if (!entry?.origin.catalogId) return false;
  const owner = revisedGrantClass(option);
  if (owner === "Ranger") {
    const { origin, subclass } = entry;
    return (origin.name === "Ranger" && origin.book === "XPHB" || origin.name === "Hunter" && origin.book === "WoW")
      && (option.kind === "subclass" ? subclass?.catalogId === option.id
        : !!subclass?.catalogId && subclass.name === "Fey Wanderer" && subclass.book === "TCE");
  }
  return (entry.origin.book === "XPHB" || entry.origin.book === "WoW")
    && entry.origin.name === owner
    && (option.kind === "subclass" ? entry.subclass?.catalogId === option.id
      : entry.subclass?.name === "Circle of Dreams" && entry.subclass.book === "XGE");
}
