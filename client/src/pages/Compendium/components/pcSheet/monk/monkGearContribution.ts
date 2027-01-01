import type { PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import { monkEquipment } from "shared/domain/encounters/dnd5e/pcMonk/gear.js";
import { pcMonk } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import type { GearContributions } from "../gear/gearGroups.js";

/** What a belt or a tattoo gives a Monk beside its item effects: the Focus DC and a use for each dawn. */
export function addMonkGearContribution(row: PcInventoryRow, sheet: PcSheet, out: GearContributions) {
  const gear = row.rules?.monkGear;
  if (!gear || !pcMonk(sheet.build)) return;
  const attune = !row.copy?.attuned;
  const text = gear.kind === "belt" ? `+${gear.bonus} to Monk save DC · recovers Focus once per dawn` : "Eldritch Maul once per dawn";
  if (attune || !row.equipped) {
    out.waiting.push({ needs: row.equipped ? "attuned" : "equipped", text: !row.equipped && attune ? text + " (also needs attunement)" : text });
    return;
  }
  const overruled = gear.kind === "belt" && gear.bonus < monkEquipment(sheet.inventory.items).dc;
  out.active.push({ needs: "attuned", text, ...(overruled && { overruled }) });
}
