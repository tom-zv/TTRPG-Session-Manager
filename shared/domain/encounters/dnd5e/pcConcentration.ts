import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { PcCommandResult } from "./pcResources.js";
import { chosenCasting, itemCastSpell, pcCastTiming, replacesConcentration, scrollCastingTime, tomeCastingTime, walkerSpell, type PcCastRules, type PcCastTiming } from "./pcCastingTime.js";
import { wizardCastingTime } from "./pcWizard/cast.js";

type Plan = Omit<Extract<PcCommandResult, { ok: true }>, "ok" | "revisions">;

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

/** Dedicated actions have already verified their grant, focus, spell, and price.
 * XPHB p81: Wild Companion takes one Magic action. Mending (p297) still takes a minute. */
export function commandCastingTime(
  sheet: PcSheet, command: PcSheetCommand, plan: Plan, rules?: PcCastRules,
): PcCastTiming | undefined {
  const { cast, change } = plan;
  const spells = sheet.calculated.spells;
  if (cast) {
    const spell = spells.find(row => row.id === cast.spellId && row.sourceId === cast.sourceId);
    if (spell && command.kind === "wizardVolume" && command.action.kind === "tome") return tomeCastingTime(spell, rules);
    if (spell) return wizardCastingTime(sheet, spell, cast.payment, command.kind === "cast" ? command.wizard : undefined,
      command.kind === "cast" ? chosenCasting(spell, command, rules) : rules);
  }
  const sustain = { longCast: false, sustained: true };
  if (command.kind === "wizard") {
    const { action } = command;
    if (action.kind === "useScrivener" || action.kind === "useScroll") {
      const state = sheet.play.wizards?.find(row => row.classId === command.classId);
      const scroll = action.kind === "useScroll" ? state?.scrolls?.[action.index] : undefined;
      if (scroll) return scrollCastingTime(sheet, scroll, rules);
      const spell = spells.find(row => row.id === state?.scroll);
      if (spell) return pcCastTiming(spell, { payment: { kind: "item" }, castLevel: spell.level + 1 }, rules);
    }
  }
  if (command.kind === "castItem" && change.castsSpell) {
    const spell = itemCastSpell(sheet, command);
    if (spell) return pcCastTiming(spell, { payment: { kind: "item" }, castLevel: spell.level ?? 0 }, rules);
  }
  if (command.kind === "artificer" && change.castsSpell && command.action.type === "mendCannon") {
    return { longCast: true, sustained: false };
  }
  const walker = change.castsSpell && walkerSpell(command);
  if (walker) {
    const spell = spells.find(row => row.id === walker);
    if (spell) return pcCastTiming(spell, { payment: { kind: "item" }, castLevel: spell.level }, rules);
  }
  if (command.kind === "druid" && command.action.kind === "guardian") return sustain;
}
