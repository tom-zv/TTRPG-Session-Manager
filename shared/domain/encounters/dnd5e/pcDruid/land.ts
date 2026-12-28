import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { PC_DRUID_LANDS, type PcDruidLand } from "shared/DTO/pcSheets/druid.js";
import type { PcDruid } from "./rules.js";

const resistance = { Arid: "fire", Polar: "cold", Temperate: "lightning", Tropical: "poison" } as const;

export const landKey = (land: PcDruidLand) => `spells-named-${land.toLowerCase()}-land`;

export function druidTerrain(druid: PcDruid) {
  const choice = druid.entry.subclass?.choices?.find(row => row.key === "branch.spell-package")?.selections[0];
  const name = PC_DRUID_LANDS.find(land => landKey(land) === choice?.key);
  return name && { name, resistance: resistance[name] };
}

/** Read the campaign's available options and fixed spells. Each printing keeps its own catalog IDs. */
export function landChoices(druid: PcDruid, option: PcCatalogOptionDetail) {
  const group = option.metadata.groups?.find(row => row.id === "spell-package");
  if (option.origin !== "imported" || option.name !== "Circle of the Land" || option.parent?.name !== "Druid"
    || option.kind !== "subclass" || option.id !== druid.entry.subclass?.catalogId || druid.circle !== "land" || !group) return [];
  return PC_DRUID_LANDS.flatMap(name => {
    const id = landKey(name);
    const land = group.alternatives.find(row => row.id === id);
    if (!land) return [];
    const spells = option.metadata.spellSuggestions?.filter(spell =>
      spell.spellGrant?.groupId === id && (spell.level ?? 3) <= druid.level).map(spell => spell.name) ?? [];
    return [{ name, id, label: land.label, spells, resistance: resistance[name] }];
  });
}
