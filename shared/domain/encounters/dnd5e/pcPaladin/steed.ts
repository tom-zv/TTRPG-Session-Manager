import type { PaladinAction, PaladinSteed } from "shared/DTO/pcSheets/paladin.js";
import { castPaladinSpell, findSteed } from "./casting.js";
import { steedMaximum } from "./state.js";
import { deathKnight } from "./traits.js";
import { refuse, type PaladinPlan, type PaladinUse } from "./use.js";

type Action = Extract<PaladinAction, { kind: "summon" | "steedHp" | "steedCounter" | "riderDied" }>;

export const steedTypes = {
  Celestial: { damage: "radiant", ability: "Healing Touch" },
  Fey: { damage: "psychic", ability: "Fey Step" },
  Undead: { damage: "necrotic", ability: "Ghostly Stride" },
  Fiend: { damage: "necrotic", ability: "Fell Glare" },
} as const;

export function steedAction(context: PaladinUse, action: Action): PaladinPlan {
  const { sheet, state, paladin } = context;
  if (action.kind === "summon") {
    if (action.type === "Undead" && !deathKnight(paladin.entry)) return refuse("Only a Death Knight can call an Undead steed.");
    if (!paladin.traits.steed) return refuse("Faithful Steed is unavailable at this Paladin level.");
    const result = castPaladinSpell(context, action.cast, findSteed);
    if ("ok" in result) return result;
    const rank = result.cast.castLevel;
    state.steed = { form: action.form.trim(), type: action.type, rank, hp: steedMaximum(rank), used: false, diceSpent: 0 };
    return { change: { play: { ...result.play, paladin: state } }, cast: result.cast };
  }
  if (!state.steed || !paladin.traits.steed) return refuse("Summon your steed first.");
  const { rank, hp, diceSpent, used } = state.steed;
  const max = steedMaximum(rank);
  const keep = (change: Partial<PaladinSteed>): PaladinPlan =>
    ({ change: { play: { ...sheet.play, paladin: { ...state, steed: { ...state.steed!, ...change } } } } });
  const gone = (): PaladinPlan => {
    delete state.steed;
    return { change: { play: { ...sheet.play, paladin: state } } };
  };
  switch (action.kind) {
    case "riderDied": return gone();
    case "steedCounter": {
      const spend = action.change === "spend";
      if (action.counter === "ability") {
        return used === spend ? refuse("That use is already recorded.", "resource") : keep({ used: spend });
      }
      const next = diceSpent + (spend ? 1 : -1);
      return next < 0 || next > rank ? refuse("No steed Hit Die to adjust.", "resource") : keep({ diceSpent: next });
    }
    case "steedHp": {
      if (action.change === "damage") return action.amount >= hp ? gone() : keep({ hp: hp - action.amount });
      const die = action.change === "die";
      if (die && (diceSpent >= rank || action.amount > 10)) return refuse("Use a remaining d10 and enter its roll.");
      if (hp >= max) return refuse("The steed is at full HP.");
      return keep({ hp: Math.min(max, hp + action.amount + (die ? 2 : 0)), ...(die && { diceSpent: diceSpent + 1 }) });
    }
  }
}
