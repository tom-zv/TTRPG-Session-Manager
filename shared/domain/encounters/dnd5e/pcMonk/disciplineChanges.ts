import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcFeature, PcFeatureChoice } from "shared/DTO/pcSheets/types.js";
import type { PcFreePick } from "../pcPrerequisites.js";

// PHB pp80–81. Slot 0 is the fixed Elemental Attunement award. Each other slot is
// identified by its original level, even if it has since been exchanged more than once.
export const disciplineLevels = [3, 6, 11, 17];
export const disciplineSwap = (level: number) => "monk-ed-" + level;
export const disciplineSlot = (slot: number) => slot === 0 ? "Elemental Attunement" : "level " + slot + " discipline";
const primary = (level: number) => "optionalfeatureProgression-1-" + level;
const exchange = (level: number, slot: number) => disciplineSwap(level) + "-" + slot;
const exchangeGroup = (level: number) => "branch." + disciplineSwap(level);

/** The answers through this class level. A blank exchange leaves the old pick in force. */
function positions<T>(through: number, fixed: T, answer: (key: string) => T | undefined) {
  const slots = new Map([[0, fixed]]);
  for (const level of disciplineLevels) {
    if (level > through) break;
    const learned = answer(primary(level));
    if (learned === undefined) continue;
    for (const slot of slots.keys()) {
      const change = answer(exchange(level, slot));
      if (change !== undefined) slots.set(slot, change);
    }
    slots.set(level, learned);
  }
  return slots;
}

/** Give the player the actual name of each earlier pick. Don't expose a choice the character never made. */
export function namedDisciplines(key: string, values: PcCatalogValue[], answers: readonly PcFeatureChoice[]) {
  const level = disciplineLevels.find(n => exchangeGroup(n) === key);
  if (!level) return values;
  const slots = positions(level - 1, disciplineSlot(0), id => answers.find(row => row.key === id)?.selections[0]?.label);
  return values.flatMap(value => {
    if (value.value === "keep") return [value];
    const name = slots.get(Number(value.value));
    return name ? [{ ...value, label: "Replace " + name }] : [];
  });
}

export function replacedDisciplines(entry: PcClass, features: PcFeature[]) {
  const linked = new Map<string, PcFeature>();
  const answers = entry.subclass?.choices ?? [];
  for (const feature of features) {
    const from = feature.from;
    if (from?.ref === "subclass:" + entry.id && answers.some(row => row.key === from.choice
      && row.selections.some(selection => selection.catalogId === feature.source.catalogId))) linked.set(from.choice, feature);
  }
  const active = positions<PcFeature | null>(entry.level, null, key => linked.get(key));
  const held = new Set(active.values());
  return (feature: PcFeature, fixed: boolean) => {
    if (!feature.from) return fixed && !held.has(null);
    return linked.get(feature.from.choice) === feature && !held.has(feature);
  };
}

/** Keep the published outright-grant exclusion until the first opportunity to re-learn an exchanged Attunement. */
export const canRelearnAttunement = (owner: Partial<Pick<PcCatalogOptionDetail, "metadata" | "origin">>, choice: PcCatalogChoice) =>
  owner.origin === "imported" && owner.metadata?.monkRule === "four" && (choice.level ?? 0) > 3;

/** The catalog picker and the locked save share this check. An earlier exchange may free a discipline for a later level. */
export function repeatsDiscipline(
  option: PcCatalogOptionDetail | null | undefined, candidate: PcFreePick, accepted: readonly PcFreePick[],
): boolean | undefined {
  const { choice, owner, targetId } = candidate;
  if (option?.origin !== "imported" || option.metadata.monkRule !== "four" || choice.kind !== "optionalFeature"
    || !choice.filter.families.includes("ED")) return;
  const fixed = option.references.find(row => row.relation === "grant" && row.option.kind === "optionalFeature"
    && !row.option.hidden && row.option.families?.includes("ED"))?.option.id;
  const picks = new Map(accepted.filter(row => row.owner === owner && row.choice.key !== choice.key)
    .map(row => [row.choice.key, row.targetId]));
  picks.set(choice.key, targetId);
  const slots = new Map<number, number | undefined>([[0, fixed]]);
  for (const level of disciplineLevels) {
    const known = new Set(slots.values());
    const learned = picks.get(primary(level));
    if (learned !== undefined && known.has(learned) && learned === targetId) return true;
    if (learned !== undefined) known.add(learned);
    for (const slot of slots.keys()) {
      const change = picks.get(exchange(level, slot));
      if (change === undefined) continue;
      if (known.has(change) && change === targetId) return true;
      slots.set(slot, change);
    }
    if (learned !== undefined) slots.set(level, learned);
  }
  return false;
}
