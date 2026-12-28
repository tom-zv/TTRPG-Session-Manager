import type { PcPlayState, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { WizardLiveCommand, WizardState } from "shared/DTO/pcSheets/wizard.js";
import { replacesConcentration, type PcCastRules } from "../pcCastingTime.js";
import { pcPlantGrowth } from "../pcPlantGrowth.js";
import { wizardCastingTime } from "./cast.js";
import { activeWizardForm } from "./shape.js";
import { withWizard, type WizardSuccess } from "./state.js";

export interface WizardBoardUpdate {
  shape?: "start" | "end";
  reaction?: true;
  tempHp?: number;
}

/** Only actions that must also change encounter state pass through the board queue. */
export function wizardBoardCommand(command: PcSheetCommand): command is WizardLiveCommand {
  return command.kind === "cast" || (command.kind === "wizard" && command.action.kind === "endShape")
    || (command.kind === "wizardVolume" && command.action.kind === "acceptHp" && command.action.replace);
}

export function requiresWizardBoard(sheet: PcSheet, command: PcSheetCommand, rules?: PcCastRules): command is WizardLiveCommand {
  if (sheet.context.authority.kind !== "live" || !wizardBoardCommand(command)) return false;
  if (command.kind !== "cast" || command.wizard?.shape || command.clearcasting) return true;
  const spell = sheet.calculated.spells.find(row => row.sourceId === command.sourceId && row.id === command.spellId);
  return !!(spell && activeWizardForm(sheet.build, sheet.play) && replacesConcentration(
    wizardCastingTime(sheet, spell, command.payment, command.wizard,
      command.plantGrowth === "enrichment" && pcPlantGrowth(spell) ? { ...rules, longCast: true } : rules),
  ));
}

export function retainWizardBeast(play: PcPlayState, state: WizardState, form: NonNullable<WizardState["form"]>) {
  const { at, beast } = form;
  const older = (state.formHistory ?? []).filter(row => row.at !== at);
  return withWizard(play, { ...state, form: undefined, formHistory: [...older, { at, beast }] });
}

/** The locked command works against live HP. Never write those into the saved balance used by Reset. */
export function splitWizardBoard(sheet: PcSheet, command: PcSheetCommand, change: WizardSuccess["change"]) {
  let play = change.play;
  if (!play || change.items || change.build || change.currentHp !== undefined) return;
  const before = activeWizardForm(sheet.build, sheet.play);
  const after = activeWizardForm(sheet.build, play);
  const update: WizardBoardUpdate = command.kind === "cast" && command.clearcasting ? { reaction: true } : {};
  if (after && before?.at !== after.at) {
    update.shape = "start";
    if (after.temporary) update.tempHp = play.tempHp;
  } else if (before && !after) {
    update.shape = "end";
    if (before.temporary) update.tempHp = 0;
    const owner = sheet.play.wizards?.find(row => row.form === before);
    if (!owner) return;
    const current = play.wizards?.find(row => row.classId === owner.classId) ?? { classId: owner.classId };
    play = retainWizardBeast(play, current, before);
  } else if (command.kind === "wizardVolume" && command.action.kind === "acceptHp" && command.action.replace) {
    update.tempHp = play.tempHp;
  } else if (!update.reaction) return;
  change.play = { ...play, tempHp: sheet.play.tempHp };
  change.wizardBoard = update;
  return update;
}
