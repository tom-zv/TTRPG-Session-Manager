import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { chosenCasting, replacesConcentration, type PcCastRules } from "./pcCastingTime.js";
import { wizardCastingTime } from "./pcWizard/cast.js";

/** The reminder on a cast that needs concentration, while the board holds another. */
export function concentrationWarning({ context: { authority } }: PcSheet) {
  return authority.kind === "live" && authority.combat.isConcentrating ? "End the previous concentration effect on the combat board" : undefined;
}

/** Whether this cast would end the caster's concentration. */
export function endsConcentration(sheet: PcSheet, command: PcSheetCommand, rules?: PcCastRules) {
  if (command.kind !== "cast") return false;
  const spell = sheet.calculated.spells.find(row => row.sourceId === command.sourceId && row.id === command.spellId);
  return !!spell && replacesConcentration(wizardCastingTime(sheet, spell, command.payment, command.wizard, chosenCasting(spell, command, rules)));
}
