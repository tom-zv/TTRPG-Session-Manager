import type { PcClassId, PcFeatureId, PcPoolId } from "./types.js";

export const BEAST_FORMS = ["land", "sea", "sky"] as const;
export type BeastForm = typeof BEAST_FORMS[number];
export const BEAST_DAMAGE = ["bludgeoning", "piercing", "slashing"] as const;
export type BeastDamage = typeof BEAST_DAMAGE[number];

/** The right to one Primal Companion, proven on the saved build. `form` is the saved level 3 answer, once there is one. */
export interface PrimalBeastGrant {
  classId: PcClassId;
  featureId: PcFeatureId;
  form?: BeastForm;
}

/** The present body. Its maximum HP, AC, attack, DC and dice are worked out from the Ranger on each read. */
export interface PrimalBeast {
  classId: PcClassId;
  featureId: PcFeatureId;
  /** The form it was summoned in. A later answer waits for the next body. */
  form: BeastForm;
  damage: BeastDamage;
  /** 0: fallen. The body waits for a paid return or a replacement. */
  hp: number;
  tempHp?: number;
  hitDiceSpent?: number;
  /** The slot is paid. The fallen beast returns once the minute has passed. */
  returning?: true;
  /** The play revision that brought this body. Every command names it, so none reaches a later body. */
  stamp: number;
}

export type PrimalBeastAction =
  | { type: "summon"; damage: BeastDamage }
  | { type: "damage" | "heal" | "tempHp"; stamp: number; amount: number }
  /** Touch, a Magic action and a slot. The table confirms the hour. */
  | { type: "revive"; stamp: number; poolId: PcPoolId; withinHour: true }
  /** The table confirms the minute. */
  | { type: "return"; stamp: number; minutePassed: true }
  /** The Ranger died, not merely fell. The beast vanishes. */
  | { type: "ownerDied"; stamp: number };

export interface PrimalBeastShortRest { stamp: number; hitDice: number[] }
export interface PrimalBeastLongRest { stamp: number; replace: BeastDamage }
