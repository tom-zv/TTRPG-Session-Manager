import type { PcInventoryRow, PcPlayState, PcPoolId, PcPoolView } from "shared/DTO/pcSheets/types.js";

/** One use until dawn of a worn item. Item spell IDs end in a lowercase name or a #number, so these
 * stay distinct even after a spell is renamed. */
type WornItemUse = "Devout" | "Focus" | "Maul";
export const wornItemUse = (row: PcInventoryRow, use: WornItemUse, label: string, book: string): Omit<PcPoolView, "current" | "spent"> => ({
  id: `item:${row.rowId}:${use}`, label: `${row.name} · ${label}`, source: { name: row.name, book },
  kind: "item", capacity: 1, recovery: [{ on: "dawn", kind: "manual" }],
});

export const isWornItemUse = (id: PcPoolId, use = "Devout|Focus|Maul") => new RegExp(`^item:.*:(${use})$`).test(id);

/** An unworn or temporarily hidden item still recovers at dawn. */
export function recoverWornItemUses(spent: PcPlayState["spent"]) {
  for (const id of Object.keys(spent) as PcPoolId[]) if (isWornItemUse(id)) delete spent[id];
}
