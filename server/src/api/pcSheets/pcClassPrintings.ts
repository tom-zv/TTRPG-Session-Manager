import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcClass } from "shared/DTO/pcSheets/types.js";
import { classPrintings } from "shared/domain/encounters/dnd5e/pcClassPrintings.js";

/** Called with resolved origins. Keep old duplicate rows editable, including removing either one. */
export async function repeatedClass(
  classes: readonly PcClass[], before: readonly PcClass[], read: (id: number) => Promise<PcCatalogOptionIdentity | null>,
) {
  const added = (entry: PcClass) => !before.some(row => row.id === entry.id && row.origin.catalogId === entry.origin.catalogId);
  for (const { names, holds } of classPrintings) {
    const candidates = classes.filter(entry => holds(entry) || (entry.origin.catalogId !== undefined && names.includes(entry.origin.name)));
    if (candidates.length < 2 || !candidates.some(added)) continue;
    const official = [];
    for (const entry of candidates) {
      const { catalogId } = entry.origin;
      if (holds(entry) || (catalogId !== undefined && holds(entry, await read(catalogId)))) official.push(entry);
    }
    const extra = official.find(added);
    if (official.length > 1 && extra) return { name: names[0], index: classes.indexOf(extra) };
  }
}
