import type { PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { isWizard, wizardFeature } from "./features.js";
import { wizardPool, wizardSpend } from "./pools.js";
import { insufficient, wizardSpells, wizardState, withWizard, type WizardPlan } from "./state.js";

/** Called only after the ordinary rest and its payments have been checked, including an interrupted Long Rest's short benefit. */
export function wizardRest(sheet: PcSheet, rest: Extract<PcRest, { completed: true }> | undefined, plan: WizardPlan, rollDie?: (sides: number) => number): WizardPlan {
  if (!rest || "ok" in plan) return plan;
  let play = plan.change.play ?? sheet.play;
  const long = rest.kind === "long";
  for (const entry of sheet.build.classes.filter(isWizard)) {
    const state = { ...wizardState(play, entry) };
    state.prepare = long ? "long" : wizardFeature(sheet.build, entry, "memorize") ? "short" : undefined;
    state.cantrip = long ? true : undefined;
    state.stoneReady = long && wizardFeature(sheet.build, entry, "stone") ? true : undefined;
    delete state.transmuted;
    state.mastery = long && wizardFeature(sheet.build, entry, "mastery") ? true : undefined;
    state.scrivener = long && wizardFeature(sheet.build, entry, "scrivener") ? true : undefined;
    state.awaken = !long && wizardFeature(sheet.build, entry, "awakened") ? true : undefined;
    delete state.cast;
    delete state.lastVolume;
    state.volumes = state.volumes?.map(row => ({
      ...row, semblance: undefined, offeredHp: undefined, ...(rest.kind === "long" && rest.dawn && { usedTongue: undefined }),
    }));
    delete state.eye;
    delete state.seeInvisible;
    delete state.usedThisTurn;
    delete state.illusions;
    delete state.memory;
    delete state.singing;
    delete state.deflection;
    delete state.deflectionAt;
    delete state.deflectionTurn;
    delete state.deflectionBuried;
    delete state.bloodied;
    delete state.density;
    if (long) delete state.concentrating;
    delete state.horizon;
    delete state.bead;
    if (state.form?.temporary && play.tempHp) play = { ...play, tempHp: 0 };
    delete state.form;
    delete state.previousForm;
    delete state.formHistory;
    delete state.openingFormAt;
    delete state.alteration;
    if (long) {
      delete state.scroll;
      delete state.overchannel;
      state.lost = state.lost?.flatMap(row => row.rests > 1 ? [{ ...row, rests: row.rests - 1 }] : []);
      if (state.future && play.exhaustion < sheet.play.exhaustion) state.future--;
      if (!state.future) delete state.future;
      delete state.outcome;
      const portent = wizardPool(sheet, entry, "portent");
      state.portent = portent && rollDie ? Array.from({ length: portent.capacity }, () => rollDie(20)) : undefined;
    } else if (rest.arcaneRecovery?.classId === entry.id) {
      if (state.missing?.length && !wizardSpells(sheet, entry).some(row => row.inSpellbook)) {
        return insufficient("Recover or replace your book before using Arcane Recovery.");
      }
      const song = wizardPool(sheet, entry, "bladesong");
      if (song?.spent) play = wizardSpend(play, song, -1);
      if (rest.arcaneRecovery.holdingBook !== false && wizardFeature(sheet.build, entry, "gravePower") && play.exhaustion) {
        play = { ...play, exhaustion: play.exhaustion - 1 };
      }
    }
    if (wizardFeature(sheet.build, entry, "surge") && (long || !state.surges)) state.surges = 1;
    play = withWizard(play, state);
  }
  return play === sheet.play ? plan : { ...plan, change: { ...plan.change, play } };
}
