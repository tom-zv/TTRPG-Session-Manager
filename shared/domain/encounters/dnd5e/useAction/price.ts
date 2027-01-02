import type { UseCost } from "../../../dnd5e/featureUse.js";
import type { StandardCondition } from "../../../dnd5e/effects/conditionRules.js";
import type { ResolvedStep } from "./resolve.js";

/** What a use takes from its counter, and where a price that follows from what is entered comes from. */
export interface UsePrice {
  amount: number;
  hp: number;
  /** One for each creature it ends on, however many effects impose it there. */
  conditions: StandardCondition[];
}

/** The one place that works out a price, but for a slot, which is always one. `steps` are those of the use itself, as they were filled in. */
export function priceOf({ amount, per = {} }: UseCost, steps: readonly ResolvedStep[], level = 0): UsePrice {
  const rows = steps.flatMap(step => step.rows);
  const hp = per.hp ? rows.reduce((sum, { heal }) => sum + (typeof heal === "number" ? heal : 0), 0) : 0;
  const ended = new Map(per.condition ? rows.flatMap(({ target, ends }) => ends.flatMap(({ conditions = [] }) =>
    conditions.map(condition => [`${target.instanceId}:${condition}`, condition] as const))) : []);
  return { amount: (amount ?? 0) + Math.max(1, level) * (per.level ?? 0) + hp * (per.hp ?? 0) + ended.size * (per.condition ?? 0), hp, conditions: [...ended.values()] };
}

const list = new Intl.ListFormat("en", { type: "conjunction" });
/** "7 HP and Poisoned: 12 points" */
export const priceText = ({ amount, hp, conditions }: UsePrice) =>
  `${list.format([...hp ? [`${hp} HP`] : [], ...conditions.map(name => name.charAt(0).toUpperCase() + name.slice(1))])}: ${amount} ${amount === 1 ? "point" : "points"}`;
