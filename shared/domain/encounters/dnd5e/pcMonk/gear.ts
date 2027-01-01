import type { PcMonkGear } from "shared/DTO/pcSheets/monk.js";
import type { PcBuild, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { wornItemUse } from "../pcWornItemUses.js";
import { pcMonk } from "./grants.js";

/** FTD p23 and TCE p126: what the rows of the item cannot say. Caller checks import provenance and visibility. */
export function monkGear(name: string, source: string): PcMonkGear | undefined {
  const rank = source === "FTD" && /^\+([123]) Dragonhide Belt$/.exec(name);
  if (rank) return { kind: "belt", bonus: Number(rank[1]) as 1 | 2 | 3 };
  if (name === "Eldritch Claw Tattoo" && source === "TCE") return { kind: "tattoo" };
}

/** Both need attunement. */
export function monkEquipment(rows: readonly PcInventoryRow[]) {
  const active = rows.flatMap(row => {
    const gear = row.rules?.monkGear;
    return gear && row.equipped && row.copy?.attuned ? [{ row, gear }] : [];
  });
  return { active, dc: Math.max(0, ...active.map(({ gear }) => gear.kind === "belt" ? gear.bonus : 0)) };
}

/** The belt's Focus recovery and the tattoo's Eldritch Maul, once each per dawn. */
export function monkGearPools(build: PcBuild, items: readonly PcInventoryRow[]) {
  if (!pcMonk(build)) return [];
  return monkEquipment(items).active.flatMap(({ row, gear: { kind } }) => kind === "belt" ? [wornItemUse(row, "Focus", "Recover Focus", "FTD")]
    : kind === "tattoo" ? [wornItemUse(row, "Maul", "Eldritch Maul", "TCE")] : []);
}
