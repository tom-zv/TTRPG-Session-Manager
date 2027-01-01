import { castOptionsOf, selectedOptions } from "./useAction/castOptions.js";
import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { optionTerms, chosenCasting, itemCastSpell, itemSpellLevel, pcCastTiming, replacesConcentration, type PcCastRules, type PcCastTiming } from "./pcCastingTime.js";
import { timingSpends } from "./combat/turnSpends.js";
import { wizardCastingTime } from "./pcWizard/cast.js";

/** The reminder on a cast that needs concentration, while the board holds another. */
export function concentrationWarning({ context: { authority } }: PcSheet) {
  return authority.kind === "live" && authority.combat.isConcentrating ? "End the previous concentration effect on the combat board" : undefined;
}

/** How this cast from the sheet or from an item goes, by its printing, payment and choices. Undefined for any other command,
 * and for an item that gives the effect of a spell without casting it. */
export function castTiming(sheet: PcSheet, command: PcSheetCommand, rules?: PcCastRules): PcCastTiming | undefined {
  if (command.kind === "castItem") {
    const spell = !sheet.inventory.items.some(row => row.rowId === command.rowId && row.rules?.directMagic) && itemCastSpell(sheet, command);
    const own = spell && pcCastTiming(spell, { payment: { kind: "item" }, castLevel: itemSpellLevel(spell, rules?.catalog) ?? 0 }, spell.noConcentration ? { ...rules, brief: true } : rules);
    return own ? spell.timing ? { ...own, longCast: false, spends: timingSpends(spell.timing) } : own : undefined;
  }
  if (command.kind !== "cast") return undefined;
  const spell = sheet.calculated.spells.find(row => row.sourceId === command.sourceId && row.id === command.spellId);
  if (!spell) return;
  const chosen = chosenCasting(spell, command, rules);
  const options = command.options && selectedOptions(castOptionsOf(sheet, spell, spell.level), command.options).selected;
  return wizardCastingTime(sheet, spell, command.payment, command.wizard, optionTerms(spell, { payment: command.payment, castLevel: spell.level }, options, chosen));
}

/** Whether this cast would end the caster's concentration. */
export function endsConcentration(sheet: PcSheet, command: PcSheetCommand, rules?: PcCastRules) {
  const timing = command.kind === "cast" ? castTiming(sheet, command, rules) : undefined;
  return !!timing && replacesConcentration(timing);
}
