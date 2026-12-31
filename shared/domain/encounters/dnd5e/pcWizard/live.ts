import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { WizardLiveCommand } from "shared/DTO/pcSheets/wizard.js";
import { activeWizardForm } from "./shape.js";
import type { WizardSuccess } from "./state.js";

export interface WizardBoardUpdate {
  shape?: "start" | "end";
  reaction?: true;
  tempHp?: number;
}

/** Only actions that must also change encounter state pass through the board queue. */
export function wizardBoardCommand(command: PcSheetCommand): command is WizardLiveCommand {
  return command.kind === "cast" ? !!(command.wizard?.shape || command.clearcasting) : command.kind === "wizard" && command.action.kind === "endShape";
}

export function requiresWizardBoard(sheet: PcSheet, command: PcSheetCommand): command is WizardLiveCommand {
  return sheet.context.authority.kind === "live" && wizardBoardCommand(command);
}

/** The locked command works against live HP. Never write those into the saved balance used by Reset. */
export function splitWizardBoard(sheet: PcSheet, command: PcSheetCommand, change: WizardSuccess["change"]) {
  const { play } = change;
  if (!play || change.items || change.build || change.currentHp !== undefined) return;
  const before = activeWizardForm(sheet.build, sheet.play);
  const after = activeWizardForm(sheet.build, play);
  const update: WizardBoardUpdate = command.kind === "cast" && command.clearcasting ? { reaction: true } : {};
  if (before?.at !== after?.at) {
    update.shape = after ? "start" : "end";
    if (play.tempHp !== sheet.vitals.tempHp) update.tempHp = play.tempHp;
  } else if (!update.reaction) return;
  change.play = { ...play, tempHp: sheet.play.tempHp };
  change.wizardBoard = update;
  return update;
}
