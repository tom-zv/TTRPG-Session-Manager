import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { BeastTurn } from "shared/DTO/pcSheets/ranger.js";
import { PALADIN_TRAITS } from "./pcPaladin/traits.js";

// A tracked Paladin turn and a bound companion's turn each record what they were asked to pay. The same character pays for
// both, so a new cost is checked against both. Neither copies the other's, and each correction returns only its own.

export interface TurnCosts {
  bonus: boolean;
  /** Spent on something other than the Attack action. */
  action: boolean;
  /** The Attack action was taken, even with no attack made yet. */
  attacking: boolean;
  attacks: number;
}

/** What a Paladin's turn tracker has counted. Nothing while it is off. */
export function paladinCosts(state?: Pick<PaladinState, "turn" | "attacks"> | null): TurnCosts {
  const { turn } = state ?? {};
  if (!turn) return { bonus: false, action: false, attacking: false, attacks: 0 };
  const attacks = state?.attacks?.count ?? 0;
  // These two are activated as part of the Attack action.
  const attacking = attacks > 0 || turn.action === PALADIN_TRAITS.sacredWeapon.name || turn.action === PALADIN_TRAITS.vow.name;
  return { bonus: !!turn["bonus action"], action: !!turn.action && !attacking, attacking, attacks };
}

/** What the companion's own record says its owner paid. */
export function companionCosts(turn?: BeastTurn): TurnCosts {
  const attacks = turn?.attacks ?? 0;
  return { bonus: !!turn?.bonus, action: !!turn?.action, attacking: attacks > 0, attacks };
}
