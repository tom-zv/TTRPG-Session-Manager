import type { PcPlayState, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { PcCommandResult } from "./pcResources.js";
import { chosenCasting, itemCastSpell, pcCastTiming, replacesConcentration, scrollCastingTime, tomeCastingTime, walkerSpell, type PcCastRules, type PcCastTiming } from "./pcCastingTime.js";
import { druidCalls } from "./pcDruid/calls.js";
import { druidConcentration, endDruidConcentration } from "./pcDruid/concentration.js";
import { endMonkConcentration, monkConcentrationWarning, monkSpellName } from "./pcMonk/concentration.js";
import { monkConcentration } from "./pcMonk/state.js";
import { heldWizardConcentration, wizardCastingTime } from "./pcWizard/cast.js";
import { wizardState, withWizard } from "./pcWizard/state.js";
import { isWizard, wizardFeature } from "./pcWizard/features.js";

type Plan = Omit<Extract<PcCommandResult, { ok: true }>, "ok" | "revisions">;

function paladinDruidOrWizard(sheet: PcSheet) {
  const call = sheet.play.druid?.call;
  return sheet.play.paladin?.spells?.find(row => row.focus)?.name ?? (call ? druidCalls[call.kind].name : heldWizardConcentration(sheet));
}

/** What a class keeps on the sheet itself. The board's own hold need not include it. */
export function sheetConcentration(sheet: PcSheet): string | undefined {
  const monk = sheet.play.monk?.effects.find(monkConcentration);
  return paladinDruidOrWizard(sheet) ?? (sheet.play.druid?.shape?.form === "guardian" ? "Polymorph" : monk && monkSpellName(monk));
}

/** Show the owner of the concentration the next casting would replace. */
export function concentrationWarning(sheet: PcSheet) {
  const held = paladinDruidOrWizard(sheet);
  if (held) return "Ends " + held;
  const board = sheet.context.authority.kind === "live" && sheet.context.authority.combat.isConcentrating;
  return monkConcentrationWarning(sheet) ?? (board ? "End the previous concentration effect on the combat board" : undefined);
}

/** Whether this cast would end the caster's concentration. */
export function endsConcentration(sheet: PcSheet, command: PcSheetCommand, rules?: PcCastRules) {
  if (command.kind !== "cast") return false;
  const spell = sheet.calculated.spells.find(row => row.sourceId === command.sourceId && row.id === command.spellId);
  return !!spell && replacesConcentration(wizardCastingTime(sheet, spell, command.payment, command.wizard, chosenCasting(spell, command, rules)));
}

/** Which concentration the sheet itself holds, to compare with later. Passing rounds and pending saves do not change it. */
export function sheetFocus({ play }: PcSheet) {
  const paladin = play.paladin?.spells?.find(row => row.focus);
  const druid = play.druid && druidConcentration(play.druid);
  const monk = play.monk?.effects.find(monkConcentration);
  return JSON.stringify([
    paladin && [paladin.name, paladin.revision],
    druid && ("form" in druid ? [druid.form, druid.guardianAt] : [druid.kind, druid.at]),
    monk && [monk.key, monk.castAt],
    play.wizards?.map(({ classId, form, alteration, density, horizon, concentrating }) => [classId, form?.at, alteration, density, horizon, concentrating])
      .filter(row => row.slice(1).some(value => value !== undefined)),
  ]);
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
    if (command.kind === "paladin" && command.action.kind === "undeadSpirit") {
      return { longCast: false, sustained: !command.action.mastery };
    }
    if (spell && command.kind === "wizardVolume" && command.action.kind === "tome") return tomeCastingTime(spell, rules);
    if (spell) return wizardCastingTime(sheet, spell, cast.payment, command.kind === "cast" ? command.wizard : undefined,
      command.kind === "cast" ? chosenCasting(spell, command, rules) : rules);
  }
  const sustain = { longCast: false, sustained: true };
  if (command.kind === "wizard") {
    const { action } = command;
    if (action.kind === "density" || action.kind === "horizon" || action.kind === "alter"
      || action.kind === "concentrate" && action.active) return sustain;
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
  if (command.kind === "monk" && change.castsSpell && change.play?.monk?.effects.some(row =>
    row.castAt === sheet.revisions.play + 1 && monkConcentration(row))) return sustain;
}

/** XPHB p363. Interrupt the old casting, never the new one that the same command just paid for.
 * Shape-Shifter's board link and owned HP are settled by wizardCast and splitWizardBoard. */
export function settleConcentration(sheet: PcSheet, command: PcSheetCommand, plan: Plan, timing?: PcCastTiming) {
  const { change } = plan;
  const start = change.play ?? sheet.play;
  let play: PcPlayState = start;
  const monk = play.monk?.effects.find(monkConcentration);
  const druid = play.druid && druidConcentration(play.druid);
  const revision = sheet.revisions.play + 1;
  const paladin = play.paladin;
  const focus = paladin?.spells?.find(row => row.focus);
  const nextPaladin = focus?.revision === revision;
  const nextMonk = monk?.castAt === revision;
  const nextDruid = !!druid && ("form" in druid ? druid.guardianAt : druid.at) === revision;
  if (!(nextPaladin || nextMonk || nextDruid || timing && replacesConcentration(timing))) return;
  if (paladin && focus && !nextPaladin) {
    play = { ...play, paladin: { ...paladin, spells: paladin.spells?.filter(row => row !== focus) } };
  }
  if (druid && !nextDruid) play = endDruidConcentration(play);
  if (monk && !nextMonk) play = endMonkConcentration(play);
  for (const entry of sheet.build.classes.filter(isWizard)) {
    const state = wizardState(play, entry);
    const action = command.kind === "wizard" && entry.id === command.classId && command.action;
    // The board and tracked spells each own their checks and expiry. Only an
    // untracked casting off the board needs a manual Durable Magic flag.
    const sustained = sheet.context.authority.kind === "persistent" && !nextMonk && !nextDruid && !nextPaladin && timing?.sustained;
    play = withWizard(play, {
      ...state,
      alteration: action && action.kind === "alter" ? state.alteration : undefined,
      density: action && action.kind === "density" ? state.density : undefined,
      horizon: action && action.kind === "horizon" ? state.horizon : undefined,
      concentrating: sustained && wizardFeature(sheet.build, entry, "durableMagic") ? true : undefined,
    });
  }
  if (play !== start) change.play = play;
}
