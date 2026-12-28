import type { PcClass, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { WizardAction, WizardState } from "shared/DTO/pcSheets/wizard.js";
import { endWizardShape } from "./shape.js";
import { wizardStone } from "./stone.js";
import { wizardWriting } from "./writing.js";
import { wizardFeature, type WizardFeature } from "./features.js";
import { inBook, insufficient, unavailable, wizardSpells, wizardState, withWizard, type WizardPlan } from "./state.js";
import { wardPool, wizardPool, wizardSlots, wizardSpend, type WizardCounter } from "./pools.js";
import { canSing, trackedSpell } from "./bonuses.js";
import { divinationSlots, isCounter, memoryLimit, paidCast, slottedCast, spentSlot } from "./cast.js";

export const wizardRecharge = {
  teleport: { requires: "distant", minimum: 3 }, splinter: { requires: "splinter", minimum: 5 }, illusorySelf: { requires: "illusorySelf", minimum: 2 },
} as const;

export function wizardAction(sheet: PcSheet, entry: PcClass, action: WizardAction, rollDie?: (sides: number) => number, live = false): WizardPlan {
  const { build, play } = sheet;
  const state = wizardState(play, entry);
  if (state.form && action.kind !== "maintainShape" && action.kind !== "endShape") {
    return unavailable("Your gear is melded. End Shape-Shifter to use it.");
  }
  const spell = state.cast && sheet.calculated.spells.find(row => row.id === state.cast!.spell);
  const paid = paidCast(sheet, state);
  const slotted = slottedCast(sheet, state);
  const has = (key: WizardFeature) => !!wizardFeature(build, entry, key);
  const pool = (key: WizardCounter) => wizardPool(sheet, entry, key);
  const take = (key: WizardCounter): PcPlayState | undefined => {
    const found = pool(key);
    return found?.current ? wizardSpend(play, found) : undefined;
  };
  const save = (fields: Partial<WizardState>, next = play) => ({ change: { play: withWizard(next, { ...state, ...fields }) } });
  const unavailableNow = () => unavailable("The feature, cost or triggering event is unavailable.");
  const persistent = sheet.context.authority.kind === "persistent";
  const board = (): WizardPlan => ({ ok: false, issue: { kind: "conflict", reason: "liveAuthority", message: "Use the encounter for this change to your vitals.", domain: "play" } });
  const strength = sheet.calculated.abilities.int.modifier;
  switch (action.kind) {
    case "stone":
    case "lendStone":
    case "takeStone":
    case "masterStone":
      return wizardStone(sheet, entry, action, rollDie);
    case "use": {
      const next = take(action.feature);
      return next ? { change: { play: next } } : insufficient("No uses remain for this feature.");
    }
    case "recharge": {
      const { requires, minimum } = wizardRecharge[action.feature];
      const target = pool(action.feature);
      const slot = wizardSlots(sheet, minimum).find(row => row.id === action.slot);
      if (!has(requires) || !target?.spent || !slot?.current) return unavailableNow();
      return { change: { play: wizardSpend(wizardSpend(play, slot), target, -1) } };
    }
    case "resolveWard": {
      const next = take("ward");
      if (!next || !slotted || !state.cast || state.cast.triggered || spell?.magic?.school !== "abjuration" || wardPool(sheet, entry)) return unavailableNow();
      return save({ cast: { ...state.cast, triggered: true } }, next);
    }
    case "projectWard":
    case "absorb": {
      const ward = wardPool(sheet, entry);
      if (!ward?.current || (action.kind === "projectWard" && !has("projectedWard"))) return unavailableNow();
      return { change: { play: wizardSpend(play, ward, Math.min(ward.current, action.amount)) } };
    }
    case "fuelWard": {
      const slot = wizardSlots(sheet).find(row => row.id === action.slot);
      const ward = wardPool(sheet, entry);
      if (!slot?.current || !ward?.spent) return unavailableNow();
      return { change: { play: wizardSpend(wizardSpend(play, slot), ward, -Math.min(ward.spent, slot.slotLevel! * 2)) } };
    }
    case "resolveSpell": {
      if (!spell || !isCounter(spell) || !state.cast || state.cast.resolved) return unavailableNow();
      const cast = { ...state.cast, resolved: action.stopped ? "stopped" as const : "failed" as const };
      if (has("spellBreaker") && paid) {
        const slot = spentSlot(sheet, paid.poolId);
        if (!slot) return unavailableNow();
        return save({ cast }, action.stopped ? play : wizardSpend(play, slot, -1));
      }
      if (has("surge") && (!state.cast.slot || slotted)) {
        const surges = Math.min(Math.max(1, strength), (state.surges ?? 0) + Number(action.stopped));
        return save({ cast, surges });
      }
      return unavailableNow();
    }
    case "nextTurn":
      return state.usedThisTurn ? save({ usedThisTurn: undefined }) : unavailableNow();
    case "seeInvisible":
      return state.eye === "invisibility" && has("thirdEye") ? save({ seeInvisible: true }) : unavailableNow();
    case "endSight":
      return state.seeInvisible ? save({ seeInvisible: undefined }) : unavailableNow();
    case "solid":
    case "endIllusion": {
      const current = state.illusions?.[action.index];
      if (!current || !has("reality") || (action.kind === "solid" && current.object)) return unavailableNow();
      const illusions = [...state.illusions ?? []];
      if (action.kind === "solid") illusions[action.index] = { ...current, object: action.object };
      else illusions.splice(action.index, 1);
      return save({ illusions });
    }
    case "memory":
      if (!state.memory || !has("memories") || state.memory.minutes !== undefined || action.minutes > memoryLimit(sheet.calculated.spells.find(row => row.id === state.memory?.spell), strength)) return unavailableNow();
      return save({ memory: { ...state.memory, minutes: action.minutes } });
    case "endMemory":
      return state.memory ? save({ memory: undefined }) : unavailableNow();
    case "recordPortent": {
      const tracker = pool("portent");
      if (!tracker || tracker.spent || action.rolls.length !== tracker.capacity || action.rolls.some(roll => !(Number.isInteger(roll) && roll >= 1 && roll <= 20))) {
        return unavailable("Record one d20 for each Portent before spending any.");
      }
      return save({ portent: [...action.rolls] });
    }
    case "portent": {
      const tracker = pool("portent");
      const next = take("portent");
      if (state.usedThisTurn || !tracker || !next || !state.portent || action.index >= tracker.current || !state.portent[action.index]) return unavailableNow();
      // Used dice follow the remaining dice, in reverse use order. A manual pool correction restores the last one.
      const rolls = [...state.portent];
      const [chosen] = rolls.splice(action.index, 1);
      rolls.splice(tracker.current - 1, 0, chosen);
      return save({ portent: rolls, usedThisTurn: "portent" }, next);
    }
    case "restore": {
      const slot = state.cast && divinationSlots(sheet, state.cast.rank).find(row => row.id === action.slot);
      if (!slot || !slotted || !state.cast || state.cast.triggered || state.cast.options?.restore || spell?.magic?.school !== "divination"
        || !has("expertDivination")) return unavailableNow();
      return save({ cast: { ...state.cast, triggered: true } }, wizardSpend(play, slot, -1));
    }
    case "eye": {
      const next = take("thirdEye");
      return next ? save({ eye: action.sight }, next) : unavailableNow();
    }
    case "sing": {
      const next = take("bladesong");
      if (!next || state.singing || !canSing(build, sheet.inventory.items, sheet.vitals)) return unavailable("Remove armor and shields, and end Incapacitated before singing.");
      return save({ singing: true }, next);
    }
    case "quiet":
      return state.singing && has("bladesong") ? save({ singing: undefined }) : unavailableNow();
    case "defense": {
      const slot = wizardSlots(sheet).find(row => row.id === action.slot);
      if (!slot?.current || !state.singing || !canSing(build, sheet.inventory.items, sheet.vitals) || !has("defense")) return unavailableNow();
      return { change: { play: wizardSpend(play, slot) } };
    }
    case "deflect":
      return has("deflection") ? save({ deflection: action.against, deflectionAt: sheet.revisions.play + 1, deflectionTurn: undefined, deflectionBuried: undefined }) : unavailableNow();
    case "endDeflection":
      return has("deflection") && state.deflection ? save({ deflection: undefined, deflectionAt: undefined, deflectionTurn: undefined, deflectionBuried: undefined }) : unavailableNow();
    case "concentrate":
      if (!persistent || trackedSpell(play)) return unavailable("End the spell where its Concentration is tracked.");
      return has("durableMagic") ? save({ concentrating: action.active || undefined }) : unavailableNow();
    case "surge":
      if (state.usedThisTurn || !has("surge") || !state.surges || !state.cast || !spell?.magic?.damage.length || !wizardSpells(sheet, entry).some(row => row.id === spell.id)) {
        return unavailable("Spend a surge when a Wizard spell deals damage.");
      }
      return save({ surges: state.surges - 1, usedThisTurn: "surge" });
    case "horizon":
    case "mind": {
      const mind = action.kind === "mind";
      if (!has(action.kind) || (mind ? state.mind : state.horizon)) return unavailableNow();
      const slot = action.slot && wizardSlots(sheet, mind ? 1 : 3).find(row => row.id === action.slot);
      const next = action.slot ? slot && slot.current && !pool(action.kind)?.current ? wizardSpend(play, slot) : undefined : take(action.kind);
      if (!next) return insufficient("Use the free activation first, then an available slot.");
      return save(mind ? { mind: true } : { horizon: true, density: undefined }, next);
    }
    case "endMind":
      return state.mind && has("mind") ? save({ mind: undefined }) : unavailableNow();
    case "word": {
      const next = take("word");
      if (!next || !state.mind || !has("mind")) return unavailableNow();
      const available = wizardSpells(sheet, entry).filter(row => inBook(state, row));
      const sum = (spells: typeof available) => spells.reduce((total, spell) => total + spell.level, 0);
      const chosen = available.filter(spell => action.spells.includes(spell.id));
      if (sum(available) < action.total) {
        if (!persistent) return board();
        return { change: { play: withWizard(next, { ...state, mind: undefined }), currentHp: 0 } };
      }
      if (chosen.length !== action.spells.length || sum(chosen) < action.total) return unavailable("Set aside spells totaling at least the 3d6 roll.");
      return save({ mind: undefined, lost: [...state.lost ?? [], { spells: action.spells, rests: action.rests }] }, next);
    }
    case "density":
      return has("density") ? save({ density: action.effect, horizon: undefined }) : unavailableNow();
    case "endGravity":
      return has("density") && (state.density || state.horizon) ? save({ density: undefined, horizon: undefined }) : unavailableNow();
    case "releaseBead":
      return has("abeyance") && state.bead ? save({ bead: undefined }) : unavailableNow();
    case "future":
      if (!persistent) return board();
      if (!has("future") || play.exhaustion >= 6) return unavailableNow();
      return save({ future: (state.future ?? 0) + 1, outcome: action.outcome }, { ...play, exhaustion: play.exhaustion + 1 });
    case "familiar":
      return has("undeadBook") && spell?.magic && /^find familiar$/i.test(spell.name) ? save({ familiar: action.form }) : unavailableNow();
    case "harvest":
      if (!persistent) return board();
      if (!state.bloodied || !has("harvest") || sheet.vitals.currentHp < 1 || sheet.vitals.currentHp * 2 > sheet.vitals.maxHp) return unavailableNow();
      return { change: { play: withWizard(play, { ...state, bloodied: undefined }), currentHp: Math.min(sheet.vitals.maxHp, sheet.vitals.currentHp + entry.level) } };
    case "extinguish": {
      const slot = wizardSlots(sheet, 5).find(row => row.id === action.slot);
      return slot?.current && has("deathsMaster") ? { change: { play: wizardSpend(play, slot) } } : unavailableNow();
    }
    case "alter":
      return has("alteration") && spell?.magic && /^alter self$/i.test(spell.name) ? save({ alteration: action.form }) : unavailableNow();
    case "endAlteration":
      return state.alteration && has("alteration") ? save({ alteration: undefined }) : unavailableNow();
    case "maintainShape":
      if (!state.form?.saves?.length || !has("shapeShifter")) return unavailableNow();
      return save({ form: { ...state.form, saves: state.form.saves.length > 1 ? state.form.saves.slice(1) : undefined } });
    case "endShape":
      if (!state.form || !has("shapeShifter")) return unavailableNow();
      return persistent || live ? { change: { play: endWizardShape(play, state) } } : board();
    default:
      return wizardWriting(sheet, entry, action);
  }
}
