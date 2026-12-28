import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcClass } from "shared/DTO/pcSheets/types.js";
import { holdsMonk, monkPrinting } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";

/** Check resolved classes before granting their first level a second time.
 * Existing saves stay editable, including a character removing a duplicate. */
export async function repeatedMonk(
  classes: readonly PcClass[], before: readonly PcClass[],
  read: (id: number) => Promise<PcCatalogOptionIdentity | null>,
) {
  const candidates = classes.flatMap((entry, index) => {
    const id = entry.origin.catalogId;
    const marked = holdsMonk(entry);
    if (id === undefined || (!marked && entry.origin.name !== "Monk")) return [];
    const added = !before.some(row => row.id === entry.id && row.origin.catalogId === id);
    return [{ id, index, added, marked }];
  });
  if (candidates.length < 2 || !candidates.some(row => row.added)) return;
  const monks = [];
  for (const row of candidates) {
    const detail = row.marked ? null : await read(row.id);
    if (row.marked || detail && monkPrinting(detail)) monks.push(row);
  }
  if (monks.length > 1) return monks.find(row => row.added)?.index;
}
