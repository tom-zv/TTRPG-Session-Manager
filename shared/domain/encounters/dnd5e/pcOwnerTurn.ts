import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { BeastTurn } from "shared/DTO/pcSheets/ranger.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { PALADIN_TRAITS } from "./pcPaladin/traits.js";

// A tracked Paladin turn and a bound companion's turn each record what they were asked to pay. The same character pays for
// both, so a new cost is checked against both. Neither copies the other's, and each correction returns only its own.

export interface TurnCosts {
  bonus: boolean;
  /** Spent on something other than an attack. */
  action: boolean;
  /** An attack was made or commanded, or the Attack action was taken with no attack made yet. */
  attacking: boolean;
  attacks: number;
  /** The action told a 2014 companion to Attack. Extra Attack then leaves its Ranger one attack. */
  commanded?: true;
  /** Something that only the Attack action allows was done. That action cannot also have been the command. */
  bound?: true;
}

/** What a Paladin's turn tracker has counted. Nothing while it is off. */
export function paladinCosts(state?: Pick<PaladinState, "turn" | "attacks"> | null): TurnCosts {
  const { turn } = state ?? {};
  if (!turn) return { bonus: false, action: false, attacking: false, attacks: 0 };
  const attacks = state?.attacks?.count ?? 0;
  // These two are activated as part of the Attack action.
  const activated = turn.action === PALADIN_TRAITS.sacredWeapon.name || turn.action === PALADIN_TRAITS.vow.name;
  const attacking = attacks > 0 || activated;
  return { bonus: !!turn["bonus action"], action: !!turn.action && !attacking, attacking, attacks,
    ...((activated || state?.attacks?.lightUsed) && { bound: true }) };
}

/** What the companion's own record says its owner paid. */
export function companionCosts(turn?: Pick<BeastTurn, "attacks" | "action" | "bonus">): TurnCosts {
  const attacks = turn?.attacks ?? 0;
  const commanded = turn?.action === "command";
  return { bonus: !!turn?.bonus, action: !!turn?.action && !commanded, attacking: attacks > 0 || commanded, attacks, ...(commanded && { commanded }) };
}

type Companions = Pick<PcPlayState, "primalBeast" | "bondedBeast" | "drakeTurn">;
/** The turn of the character's one companion, whatever printing gave it. */
export const companionTurn = ({ primalBeast, bondedBeast, drakeTurn }: Companions) => primalBeast?.turn ?? bondedBeast?.turn ?? drakeTurn;

/** The attacks one action gives when it is a 2014 command instead of the Attack action. */
export const attacksBesideCommand = (attacksPerAction: number) => Math.min(1, attacksPerAction - 1);
