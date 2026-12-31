import type { PcClass, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { WizardAction, WizardState } from "shared/DTO/pcSheets/wizard.js";
import { endWizardShape } from "./shape.js";
import { wizardStone } from "./stone.js";
import { wizardWriting } from "./writing.js";
import { wizardFeature, type WizardFeature } from "./features.js";
import { inBook, unavailable, wizardSpells, wizardState, withWizard, type WizardPlan } from "./state.js";
import { portentDice, wardPool, wizardPool, wizardSlots, wizardSpend, type WizardCounter } from "./pools.js";
import { divinationSlots } from "./cast.js";

export const wizardRecharge = {
  teleport: { requires: "distant", minimum: 3 }, splinter: { requires: "splinter", minimum: 5 }, illusorySelf: { requires: "illusorySelf", minimum: 2 },
} as const;

export function wizardAction(sheet: PcSheet, entry: PcClass, action: WizardAction, live = false): WizardPlan {
  const { build, play } = sheet;
  const state = wizardState(play, entry);
  const shaped = !!state.form && !state.form.ended;
  if (shaped && action.kind !== "endShape") return unavailable("Your gear is melded. End Shape-Shifter to use it.");
  const has = (key: WizardFeature) => !!wizardFeature(build, entry, key);
  const pool = (key: WizardCounter) => wizardPool(sheet, entry, key);
  const take = (key: WizardCounter): PcPlayState | undefined => {
    const found = pool(key);
    return found?.current ? wizardSpend(play, found) : undefined;
  };
  const save = (fields: Partial<WizardState>, next = play) => ({ change: { play: withWizard(next, { ...state, ...fields }) } });
  const unavailableNow = () => unavailable("The feature or its cost is unavailable.");
  const persistent = sheet.context.authority.kind === "persistent";
  const board = (): WizardPlan => ({ ok: false, issue: { kind: "conflict", reason: "liveAuthority", message: "Use the encounter for this change to your vitals.", domain: "play" } });
  switch (action.kind) {
    case "stone":
    case "lendStone":
    case "takeStone":
    case "masterStone":
      return wizardStone(sheet, entry, action);
    case "recharge": {
      const { requires, minimum } = wizardRecharge[action.feature];
      const target = pool(action.feature);
      const slot = wizardSlots(sheet, minimum).find(row => row.id === action.slot);
      if (!has(requires) || !target?.spent || !slot?.current) return unavailableNow();
      return { change: { play: wizardSpend(wizardSpend(play, slot), target, -1) } };
    }
    case "resolveWard": {
      const next = !wardPool(sheet, entry) && take("ward");
      return next ? { change: { play: next } } : unavailableNow();
    }
    case "fuelWard": {
      const slot = wizardSlots(sheet).find(row => row.id === action.slot);
      const ward = wardPool(sheet, entry);
      if (!slot?.current || !ward?.spent) return unavailableNow();
      return { change: { play: wizardSpend(wizardSpend(play, slot), ward, -Math.min(ward.spent, slot.slotLevel! * 2)) } };
    }
    case "recordPortent": {
      const dice = portentDice(sheet, entry);
      if (!dice || dice.pool.spent || action.rolls.length !== dice.count || action.rolls.some(roll => !(Number.isInteger(roll) && roll >= 1 && roll <= 20))) {
        return unavailable("Record one d20 for each Portent before spending any.");
      }
      return save({ portent: [...action.rolls] });
    }
    case "portent": {
      const dice = portentDice(sheet, entry);
      const next = take("portent");
      if (!dice || !next || !state.portent || action.index >= dice.left || !state.portent[action.index]) return unavailableNow();
      // Used dice follow the remaining dice, in reverse use order. A manual pool correction restores the last one.
      const rolls = [...state.portent];
      const [chosen] = rolls.splice(action.index, 1);
      rolls.splice(dice.left - 1, 0, chosen);
      return save({ portent: rolls }, next);
    }
    case "surges":
      if (!has("surge") || action.count > Math.max(1, sheet.calculated.abilities.int.modifier)) return unavailableNow();
      return save({ surges: action.count || undefined });
    case "restore": {
      const slot = has("expertDivination") && divinationSlots(sheet).find(row => row.id === action.slot);
      return slot ? { change: { play: wizardSpend(play, slot, -1) } } : unavailableNow();
    }
    case "word": {
      const next = take("word");
      if (!next || !has("word")) return unavailableNow();
      const available = wizardSpells(sheet, entry).filter(row => inBook(state, row));
      const sum = (spells: typeof available) => spells.reduce((total, spell) => total + spell.level, 0);
      const chosen = available.filter(spell => action.spells.includes(spell.id));
      if (sum(available) < action.total) return persistent ? { change: { play: next, currentHp: 0 } } : board();
      if (chosen.length !== action.spells.length || sum(chosen) < action.total) return unavailable("Set aside spells totaling at least the 3d6 roll.");
      return save({ lost: [...state.lost ?? [], { spells: action.spells, rests: action.rests }] }, next);
    }
    case "future":
      if (!persistent) return board();
      if (!has("future") || play.exhaustion >= 6) return unavailableNow();
      return save({ future: (state.future ?? 0) + 1 }, { ...play, exhaustion: play.exhaustion + 1 });
    case "endShape":
      if (!shaped || !has("shapeShifter")) return unavailableNow();
      return persistent || live ? { change: { play: endWizardShape(play, state) } } : board();
    default:
      return wizardWriting(sheet, entry, action);
  }
}
