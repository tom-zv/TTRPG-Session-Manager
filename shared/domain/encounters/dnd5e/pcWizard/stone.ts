import type { PcBuild, PcClass, PcClassId, PcFeatureChoice, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import { STONE_BENEFITS, type StoneBenefit, type WizardState, type WizardStoneAction } from "shared/DTO/pcSheets/wizard.js";
import { slottedCast } from "./cast.js";
import { wizardFeature } from "./features.js";
import { wizardSlots, wizardSpend } from "./pools.js";
import { unavailable, wizardState, withWizard, type WizardPlan } from "./state.js";

/** No list releases the stone. An empty list keeps the automatic Constitution proficiency alone. */
export interface StoneChange { classId: PcClassId; benefits?: StoneBenefit[] }

const advanced = (value: string) => value === "mighty-build" || value === "tremorsense";
const benefit = (value: string): value is StoneBenefit => STONE_BENEFITS.some(id => id === value);

export function stoneBenefits(build: PcBuild, entry: PcClass): StoneBenefit[] | undefined {
  const stone = wizardFeature(build, entry, "stone");
  const pick = (group: string) => stone?.choices.find(choice => choice.key === "branch." + group)?.selections[0]?.key;
  const first = pick("stone-benefit");
  if (!first || first === "not-carried") return;
  const second = wizardFeature(build, entry, "potentStone") && pick("stone-second-benefit");
  // Old books recorded a pair under one answer, with Constitution alone in the first.
  if (second === "mighty-build-tremorsense") return first === "constitution"
    ? ["mighty-build", "tremorsense"] : [first, "tremorsense"].filter(benefit);
  return [first, ...(second ? [second] : [])].filter(benefit);
}

/** Keep an ordinary choice first so it survives losing Potent Stone on Undo. */
export function stoneAnswers(benefits: StoneBenefit[] | undefined, potent: boolean): PcFeatureChoice[] {
  const answer = (key: string, value: string) => ({ key: "branch." + key, selections: [{ key: value, label: value }] });
  if (!benefits) return [answer("stone-benefit", "not-carried")];
  const ordered = [...benefits.filter(id => !advanced(id)), ...benefits.filter(advanced)];
  const first = answer("stone-benefit", ordered[0] ?? "constitution");
  const next = ordered[1] ?? "none";
  return potent ? [first, answer("stone-second-benefit", next)] : [first];
}

export function canChangeStone(sheet: PcSheet, entry: PcClass) {
  const state = wizardState(sheet.play, entry);
  if (state.stoneReady) return true;
  if (state.crumbled || !state.cast || state.cast.triggered || !slottedCast(sheet, state)) return false;
  return !!(state.lentStone || stoneBenefits(sheet.build, entry))
    && sheet.calculated.spells.some(row => row.id === state.cast?.spell && row.magic?.school === "transmutation");
}

export function wizardStone(sheet: PcSheet, entry: PcClass, action: WizardStoneAction, rollDie?: (sides: number) => number): WizardPlan {
  const { build, play } = sheet;
  const state = wizardState(play, entry);
  if (!wizardFeature(build, entry, "stone")) return unavailable("Transmuter’s Stone is unavailable.");
  const held = stoneBenefits(build, entry);
  const potent = !!wizardFeature(build, entry, "potentStone");
  const update = (benefits: StoneChange["benefits"], fields: Partial<WizardState>, next: PcPlayState = play, hp?: number): WizardPlan => {
    if (!sheet.context.capabilities.editBuild) return unavailable("You cannot change the stone on this sheet.");
    return { change: {
      ...(action.kind === "masterStone" && action.effect === "life" && { castsSpell: true as const }),
      stone: { classId: entry.id, benefits }, play: withWizard(next, { ...state, ...fields }),
      ...(hp !== undefined && { currentHp: hp }),
    } };
  };
  if (action.kind === "stone") {
    const { benefits } = action;
    if (!canChangeStone(sheet, entry) || benefits.some(value => !benefit(value))
      || (!potent && (benefits.length !== 1 || benefits.some(advanced))) || benefits.length > 2 || new Set(benefits).size !== benefits.length) {
      return unavailable("Choose distinct benefits after a Long Rest or a slotted Transmutation.");
    }
    const lentStone = state.lentStone && !state.stoneReady ? benefits : undefined;
    return update(lentStone ? undefined : benefits, { lentStone, crumbled: undefined, stoneReady: undefined,
      cast: state.cast ? { ...state.cast, triggered: true } : undefined });
  }
  if (action.kind === "takeStone") {
    if (state.crumbled || !state.lentStone || held) return unavailable("You have no loaned stone to take back.");
    const benefits = potent ? state.lentStone : state.lentStone.filter(value => !advanced(value)).slice(0, 1);
    if (!benefits.length && !potent) return unavailable("Create a new stone after a Long Rest.");
    return update(benefits, { lentStone: undefined });
  }
  if (state.crumbled || !held || state.lentStone) return unavailable("Carry your stone first.");
  if (action.kind === "lendStone") return update(undefined, { lentStone: held });
  if (action.kind !== "masterStone" || !wizardFeature(build, entry, "masterTransmuter")) return unavailable("Master Transmuter is unavailable.");
  const slot = wizardSlots(sheet, 7).find(row => row.id === action.slot);
  if (action.slot && !slot?.current) return unavailable("A level 7 or higher slot can preserve your stone.");
  if (action.self && (!["panacea", "youth"].includes(action.effect) || sheet.context.authority.kind !== "persistent")) {
    return unavailable("Use the encounter to apply this benefit to live vitals.");
  }
  let next = slot ? wizardSpend(play, slot) : play;
  let hp: number | undefined;
  const transmuted: NonNullable<WizardState["transmuted"]> = { effect: action.effect };
  if (action.effect === "youth") {
    if (rollDie) transmuted.years = rollDie(10) + rollDie(10) + rollDie(10);
    if (action.self) next = { ...next, exhaustion: 0 };
  }
  if (action.effect === "panacea" && action.self) {
    hp = Math.min(sheet.vitals.maxHp, sheet.vitals.currentHp + Math.floor(sheet.vitals.maxHp / 2));
    transmuted.healed = hp - sheet.vitals.currentHp;
    next = { ...next, conditions: next.conditions.filter(row => !/^(poisoned|petrified)$/i.test(row.name.trim())) };
  }
  if (slot) return { change: {
    ...(action.effect === "life" && { castsSpell: true as const }), play: withWizard(next, { ...state, transmuted }),
    ...(hp !== undefined && { currentHp: hp }),
  } };
  return update(undefined, { crumbled: true, transmuted }, next, hp);
}
