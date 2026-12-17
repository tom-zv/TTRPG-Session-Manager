import { BUILT_IN_VOCABULARY } from "../../../DTO/dnd5eLibrary/types.js";
import type { EffectCondition, EffectSnapshot } from "../../../DTO/effects/types.js";

export const STANDARD_CONDITIONS = BUILT_IN_VOCABULARY.condition.filter(name => name !== "disease");
export type StandardCondition = typeof STANDARD_CONDITIONS[number];

export function isStandardCondition(value: unknown): value is StandardCondition {
  return STANDARD_CONDITIONS.some(name => name === value);
}

// Keep each parent edge. Losing one source must not clear another's incapacitation.
// Falling prone on losing consciousness is a transition, not a continuing dependency.
const implied: Partial<Record<StandardCondition, StandardCondition>> = {
  paralyzed: "incapacitated",
  petrified: "incapacitated",
  stunned: "incapacitated",
  unconscious: "incapacitated",
};

/** Validate the full graph before suppression, including edges from the rules. */
export function conditionImplications(conditions: EffectCondition[]): EffectSnapshot["implications"] | null {
  const names = new Set(conditions.map(condition => condition.name));
  if (names.size !== conditions.length) return null;
  const edges = new Map<StandardCondition, StandardCondition[]>();
  const implications: EffectSnapshot["implications"] = [];
  for (const { name, dependsOn } of conditions) {
    if (dependsOn) {
      if (!names.has(dependsOn)) return null;
      edges.set(dependsOn, [...edges.get(dependsOn) ?? [], name]);
    }
    const child = implied[name];
    if (child) {
      implications.push({ parent: name, child });
      edges.set(name, [...edges.get(name) ?? [], child]);
    }
  }

  const visiting = new Set<StandardCondition>();
  const done = new Set<StandardCondition>();
  function cyclic(name: StandardCondition): boolean {
    if (done.has(name)) return false;
    if (visiting.has(name)) return true;
    visiting.add(name);
    if (edges.get(name)?.some(cyclic)) return true;
    visiting.delete(name);
    done.add(name);
    return false;
  }
  return conditions.some(({ name }) => cyclic(name)) ? null : implications;
}
