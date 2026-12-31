import type { PcBuild, PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import { isWornItemUse, wornItemUse } from "../pcWornItemUses.js";
import { paladinOf } from "./traits.js";

/** Immutable imported identities. The inventory projection supplies this rule only for visible unedited items. */
export const isDevoutAmulet = (key: unknown) => typeof key === "string" && /^named:\+[123] amulet of the devout\|tce$/.test(key);

export function devoutPools(build: PcBuild, items: readonly PcInventoryRow[]) {
  const worn = items.filter(row => row.rules?.devout && row.itemId && row.equipped && row.copy?.attuned);
  if (!worn.length || !paladinOf(build)?.traits.channel) return [];
  return worn.map(row => wornItemUse(row, "Devout", "Channel Divinity", "TCE"));
}

export const devoutOptions = (sheet: PcSheet) => sheet.calculated.pools.filter(pool => isWornItemUse(pool.id, "Devout"));
