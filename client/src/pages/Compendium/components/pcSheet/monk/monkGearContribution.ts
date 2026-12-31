import type { PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import { monkEquipment } from "shared/domain/encounters/dnd5e/pcMonk/gear.js";
import { pcMonk } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import type { GearContributions } from "../gear/gearGroups.js";

/** The normal item modifier list cannot express a Martial Arts attack or Focus DC. */
export function addMonkGearContribution(row: PcInventoryRow, sheet: PcSheet, out: GearContributions) {
  const gear = row.rules?.monkGear;
  if (!gear || !pcMonk(sheet.build)) return;
  const attune = (gear.kind === "belt" || gear.kind === "tattoo") && !row.copy?.attuned;
  const text = gear.kind === "belt" ? `+${gear.bonus} to Monk save DC · recovers Focus once per dawn`
    : `+${gear.bonus} to Unarmed Strike attacks and damage${gear.kind === "tattoo" ? " · Eldritch Maul once per dawn" : ""}`;
  if (attune || !row.equipped) {
    out.waiting.push({ needs: row.equipped ? "attuned" : "equipped", text: !row.equipped && attune ? text + " (also needs attunement)" : text });
    return;
  }
  const best = monkEquipment(sheet.inventory.items).active.filter(entry => entry.gear.kind === gear.kind)
    .sort((a, b) => b.gear.bonus - a.gear.bonus)[0];
  out.active.push({ text, ...(best?.row.rowId !== row.rowId && { overruled: true }) });
}
