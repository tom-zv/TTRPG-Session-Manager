import type { PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";

/** These two WoW printings have identical progression links under both their own
 * class and the XPHB class whose subclasses it borrows. Only collapse the pair
 * after campaign visibility and exclusions, without touching a saved choice. */
export function warcraftSubclasses(rows: PcCatalogOptionSummary[], parentId: number | undefined) {
  if (parentId === undefined) return rows;
  const printing = (row: PcCatalogOptionSummary) => row.kind === "subclass" && row.source === "WoW"
    && row.origin === "imported" && !row.placement?.hidden && row.parent?.origin === "imported"
    && ((row.parent.name === "Monk" && row.name === "Warrior of Mystic Brews")
      || (row.parent.name === "Paladin" && row.name === "Oath of the Holy"));
  const native = rows.find(row => printing(row) && row.parent?.id === parentId && row.parent.source === "WoW");
  if (!native) return rows;
  return rows.filter(row => !(row.name === native.name && row.parent?.source === "XPHB" && printing(row)));
}
