import type { PcAbilityMinimums } from "../../../DTO/pcCatalog/types.js";
import type { PcAbility } from "../../../DTO/pcSheets/types.js";

export interface PcMulticlassClass {
  /** Absent for a typed class. */
  catalogId?: number;
  name: string;
  /** One of these sets of minimums is needed. Absent: unknown. */
  requirements?: readonly PcAbilityMinimums[];
}

export interface PcUnmetRequirement {
  catalogId?: number;
  name: string;
  /** What is still short, one entry per alternative: raising everything in any one entry meets the class. */
  unmet: PcAbilityMinimums[];
}

const shortOf = (scores: Readonly<Record<PcAbility, number>>, minimums: PcAbilityMinimums): PcAbilityMinimums =>
  Object.fromEntries(Object.entries(minimums).filter(([ability, minimum]) => scores[ability as PcAbility] < minimum));

/**
 * The classes whose multiclass requirement the scores miss when a level starts `incoming` (PHB p163, SRD 5.2.1 p24):
 * the new class first, then the classes already held. Without `incoming`, the held classes alone: what any other class
 * would meet. A first class and a further level in a held class ask nothing, and a class of unknown requirement is left
 * out. Guidance only: nothing is refused.
 */
export function unmetMulticlassRequirements(
  scores: Readonly<Record<PcAbility, number>>, held: readonly PcMulticlassClass[], incoming?: PcMulticlassClass,
): PcUnmetRequirement[] {
  if (incoming?.catalogId !== undefined && held.some(entry => entry.catalogId === incoming.catalogId)) return [];
  return [...(incoming && held.length ? [incoming] : []), ...held].flatMap(({ catalogId, name, requirements }) => {
    const unmet = requirements?.map(minimums => shortOf(scores, minimums)) ?? [];
    return unmet.length && unmet.every(short => Object.keys(short).length) ? [{ catalogId, name, unmet }] : [];
  });
}
