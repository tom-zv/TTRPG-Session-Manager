import type { StandardCondition } from "../../../dnd5e/effects/conditionRules.js";

/** An attack can still deal damage when a condition is prevented. */
export function conditionOutcome(conditions: readonly StandardCondition[], immunities: readonly { value: string; note?: string }[]) {
  const suppress = conditions.filter(condition => immunities.some(rule =>
    rule.value.toLowerCase() === condition && !rule.note?.trim()));
  // The crawler's paralysis depends on its poison, and Hypnotic Pattern's incapacity on its charm.
  // Immunity to the dependent one alone leaves the other in place.
  const active = conditions.filter(condition => !suppress.includes(condition) &&
    !(condition === "paralyzed" && suppress.includes("poisoned")) &&
    !(condition === "incapacitated" && suppress.includes("charmed")));
  const ruling = active.some(condition => immunities.some(rule => rule.value.toLowerCase() === condition));
  return { active, suppress, ruling };
}
