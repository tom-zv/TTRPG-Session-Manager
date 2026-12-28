import type { PcBuild, PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { WizardForm } from "shared/DTO/pcSheets/wizard.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { linked, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { interruptWizardEffects, wizardBloodied } from "shared/domain/encounters/dnd5e/pcWizard/bonuses.js";
import { retainWizardBeast } from "shared/domain/encounters/dnd5e/pcWizard/live.js";
import { incapacitatedInShape } from "shared/domain/encounters/dnd5e/pcWizard/shape.js";
import { clearManualWizardConcentration, withWizard } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { pcBuriedTurns } from "./pcBuriedTurns.js";
import { expireVolumeTriggers } from "shared/domain/encounters/dnd5e/pcWizard/volumePowers.js";

export function shapeEffect(id: number, alreadyActive = false): Extract<EffectChange, { type: "apply" }> {
  return {
    type: "apply", source: id, targets: [{ instanceId: id }],
    preset: { name: "Polymorph", concentration: true, endsWhen: ["sourceDead", "sourceIncapacitated"],
      ...(!alreadyActive && { duration: { kind: "minutes", count: 60, anchor: "source", boundary: "start" } }) },
  };
}

/** A Reset can only restore the saved source of the saved HP. Never attach that balance to a spell cast later. */
export function bindWizard(play: PcPlayState, bound: boolean, reset: boolean) {
  play = clearManualWizardConcentration(expireVolumeTriggers(play));
  for (const state of play.wizards ?? []) {
    const { form, previousForm } = state;
    if (bound) {
      if (form) play = withWizard(play, { ...state,
        openingFormAt: form.temporary && play.tempHp ? form.at : undefined, form: { ...form, board: {} } });
      continue;
    }
    const owner = state.openingFormAt ?? (form?.board?.startedWithGrant ? form.at
      : previousForm?.board?.startedWithGrant ? previousForm.at : undefined);
    if (reset && owner !== undefined && owner !== form?.at && play.tempHp) play = { ...play, tempHp: 0 };
    const temporary = reset ? form && owner === form.at ? true : undefined : form?.temporary;
    const kept = form && play.tempHp ? { ...form, board: undefined, temporary } : undefined;
    play = withWizard(play, { ...state, form: kept, previousForm: undefined, openingFormAt: undefined,
      formHistory: undefined, usedThisTurn: undefined, deflection: undefined, deflectionAt: undefined, deflectionTurn: undefined, deflectionBuried: undefined });
  }
  return play;
}

/** The public board handles the checks. Only this exact Concentration link sustains this casting. */
export function linkedForm(effects: RosterState["effects"], id: number, form: Pick<WizardForm, "board">) {
  const source = form.board?.application;
  if (source === 0) return effects?.manualConcentration.includes(id);
  return effects?.applications.some(app => app.id === source && app.source === id &&
    app.recipients.some(row => row.instanceId === id && linked(app, row)));
}

export type WizardConsequence = { effect?: EffectChange; clearHp?: true };

export function wizardBoardEffects(
  build: PcBuild, play: PcPlayState, member: DnD5eEntityState, events: readonly DnD5eEncounterEvent[],
  before: RosterState, board: RosterState, nextId: number,
) {
  const id = member.instanceId;
  const prior = before.entityStates.find(row => row.instanceId === id);
  const grant = events.some(event => event.type === "setTempHp" && event.values.targetId === id && !event.values.correction);
  const hit = events.some(event => event.type === "damage" && event.values.targetId === id && event.values.amount > 0);
  const hp = member.tempHp ?? 0;
  if (grant || hit || (prior && hp !== (prior.tempHp ?? 0))) play = expireVolumeTriggers(play);
  if (prior && prior.currentHp !== member.currentHp) {
    play = wizardBloodied({ build, vitals: prior }, play, member.currentHp, hit);
  }
  const vitals = { currentHp: member.currentHp, conditions: member.conditions ?? [], exhaustion: member.exhaustion ?? play.exhaustion };
  play = interruptWizardEffects(play, vitals);
  const change: WizardConsequence = {};
  const start = events.some(event => event.type === "startCombat");
  const turn = events.some(event => event.type === "nextTurn") || scheduledBoundaries(before, { type: start ? "start" : "roster", after: board }).length;
  for (let state of play.wizards ?? []) {
    if (state.deflection || (turn && state.usedThisTurn)) {
      const clock = state.deflection && pcBuriedTurns(before, board, id, !!turn, state.deflectionBuried);
      const begin = clock ? !!clock.starts.length : turn && currentSlot(board)?.memberIds.includes(id);
      const end = !!turn && (state.deflectionTurn || !!clock?.starts.some(start => start.passed));
      state = { ...state, ...(turn && { usedThisTurn: undefined }),
        deflection: end ? undefined : state.deflection,
        deflectionAt: end ? undefined : state.deflectionAt,
        deflectionTurn: !end && (state.deflectionTurn || begin && state.deflection) ? true : undefined,
        deflectionBuried: !end && clock?.buried.length ? clock.buried : undefined };
      play = withWizard(play, state);
    }
    const form = state.form;
    if (!form) continue;
    const owns = !grant && form.temporary;
    const held = linkedForm(board.effects, id, form);
    if (!hp || incapacitatedInShape(vitals) || member.inGrave || (form.board?.application !== undefined && !held)) {
      if (owns && hp) change.clearHp = true;
      if (held) change.effect = { type: "endConcentration", instanceId: id };
      play = retainWizardBeast(play, state, form);
    } else {
      const current = { ...form, temporary: owns || undefined };
      if (form.board?.application === undefined && !member.inReserve) {
        const manual = board.effects?.manualConcentration.includes(id);
        const active = board.effects?.applications.find(app => app.source === id && app.recipients.some(r => linked(app, r)));
        if (active && (active.snapshot.name !== "Polymorph" || !active.recipients.some(r => r.instanceId === id))) {
          // The GM prepared a different Concentration effect on this copy.
          if (owns) change.clearHp = true;
          play = retainWizardBeast(play, state, form);
          continue;
        }
        if (!manual && !active) change.effect = shapeEffect(id, true);
        current.board = { ...form.board, application: manual ? 0 : active?.id ?? nextId };
      }
      play = withWizard(play, { ...state, form: current });
    }
  }
  return { play, change };
}

/** An unresolved Check is still owed if combat ends before the player answers it. */
export function carryWizardSaves(play: PcPlayState, effects: NonNullable<RosterState["effects"]>, id: number) {
  for (const state of play.wizards ?? []) {
    const form = state.form;
    if (!form || !linkedForm(effects, id, form)) continue;
    const pending = effects.pending.flatMap(prompt => prompt.instanceId === id && prompt.reason === "concentration"
      && prompt.applicationId === form.board?.application && prompt.save.dc !== null ? [prompt.save.dc] : []);
    if (pending.length) play = withWizard(play, { ...state, form: { ...form, saves: [...form.saves ?? [], ...pending] } });
  }
  return play;
}
