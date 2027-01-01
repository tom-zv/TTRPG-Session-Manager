import type { HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import type { PcMonkGear } from "shared/DTO/pcSheets/monk.js";
import type { PcBuild, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { wornItemUse } from "../pcWornItemUses.js";
import { pcMonk } from "./grants.js";

/** FTD p23, XDMG p325, TCE p126 and HotDQ p94. Caller checks import provenance and visibility. */
export function monkGear(name: string, source: string): PcMonkGear | undefined {
  const rank = /^\+([123]) (Dragonhide Belt|Wraps of Unarmed Power)$/.exec(name);
  if (rank) {
    const bonus = Number(rank[1]) as 1 | 2 | 3;
    if (rank[2] === "Dragonhide Belt" && source === "FTD") return { kind: "belt", bonus };
    if (rank[2] === "Wraps of Unarmed Power" && source === "XDMG") return { kind: "wraps", bonus };
  }
  if (name === "Insignia of Claws" && source === "HotDQ") return { kind: "insignia", bonus: 1 };
  if (name === "Eldritch Claw Tattoo" && source === "TCE") return { kind: "tattoo", bonus: 1 };
}

export function monkEquipment(rows: readonly PcInventoryRow[]) {
  const active = rows.flatMap(row => {
    const gear = row.rules?.monkGear;
    if (!gear || !row.equipped || ((gear.kind === "belt" || gear.kind === "tattoo") && !row.copy?.attuned)) return [];
    return [{ row, gear }];
  });
  const bonus = (kind: PcMonkGear["kind"]) => Math.max(0, ...active.flatMap(entry => entry.gear.kind === kind ? [entry.gear.bonus] : []));
  return { active, dc: bonus("belt") };
}

/** What worn gear adds to the unarmed strikes of a Monk, and the Insignia also to a bite that is a natural weapon. */
export function monkGearHits(build: PcBuild, items: readonly PcInventoryRow[]): HitReason[] {
  if (!pcMonk(build)) return [];
  return monkEquipment(items).active.flatMap(({ row, gear: { kind, bonus } }) => kind === "belt" ? [] : [{
    source: row.name, id: `monkGear:${kind}`, ...(kind === "insignia" && { attack: "unarmed:vampiricBite" }),
    rows: (["attack", "damage"] as const).map(to => ({ kind: "add" as const, to, amount: bonus, only: { with: kind === "insignia" ? ["unarmed", "this"] : ["unarmed"] } })),
  } satisfies HitReason]);
}

/** The belt's Focus recovery and the tattoo's Eldritch Maul, once each per dawn. */
export function monkGearPools(build: PcBuild, items: readonly PcInventoryRow[]) {
  if (!pcMonk(build)) return [];
  return monkEquipment(items).active.flatMap(({ row, gear: { kind } }) => kind === "belt" ? [wornItemUse(row, "Focus", "Recover Focus", "FTD")]
    : kind === "tattoo" ? [wornItemUse(row, "Maul", "Eldritch Maul", "TCE")] : []);
}
