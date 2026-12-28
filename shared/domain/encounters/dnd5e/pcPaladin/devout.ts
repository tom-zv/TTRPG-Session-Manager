import type { PaladinAction } from "shared/DTO/pcSheets/paladin.js";
import type { PcBuild, PcInventoryRow, PcPlayState, PcPoolId, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { paladinOf } from "./traits.js";

/** Immutable imported identities. The inventory projection supplies this rule only for visible unedited items. */
export const isDevoutAmulet = (key: unknown) => typeof key === "string" && /^named:\+[123] amulet of the devout\|tce$/.test(key);

// Item spell IDs end in a lowercase name or a #number. Keep this allowance distinct even after a spell is renamed.
const suffix = ":Devout";

export function devoutPools(build: PcBuild, items: readonly PcInventoryRow[]): Omit<PcPoolView, "current" | "spent">[] {
  const worn = items.filter(row => row.rules?.devout && row.itemId && row.equipped && row.copy?.attuned);
  if (!worn.length || !paladinOf(build)?.traits.channel) return [];
  return worn.map(row => ({
    id: `item:${row.rowId}:Devout`, label: `${row.name} · Channel Divinity`, source: { name: row.name, book: "TCE" },
    kind: "item", capacity: 1, recovery: [{ on: "dawn", kind: "manual" }],
  }));
}

export const devoutOptions = (sheet: PcSheet) => sheet.calculated.pools.filter(pool => pool.kind === "item" && pool.id.endsWith(suffix));

/** An unworn or temporarily hidden item still recovers at dawn. */
export function recoverDevout(spent: PcPlayState["spent"]) {
  for (const id of Object.keys(spent) as PcPoolId[]) {
    if (id.startsWith("item:") && id.endsWith(suffix)) delete spent[id];
  }
}

export function usesChannel(action: PaladinAction) {
  switch (action.kind) {
    case "sense": case "beacon": case "group": case "sacredWeapon": case "vow":
    case "athlete": case "peace": case "guided": case "tide": return true;
    case "strike": return !!action.rider || !!action.runic;
    case "reaction": return action.reaction.rule === "violent";
    default: return false;
  }
}
