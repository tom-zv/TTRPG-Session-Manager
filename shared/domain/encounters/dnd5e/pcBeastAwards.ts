import type { PcBuild, PcClass, PcClassId, PcFeature } from "shared/DTO/pcSheets/types.js";
import { PC_AWARD_MARK, PC_COPY_MARK } from "./pcAcquire/marks.js";

// Primal Companion and Pet Specialization work only as the award of their class. The server marks what an owner gives
// (`award.<owner>`). A save marks each other linked copy (`copy.`), which then never works and never counts as the award
// (`resolveAcquirePlan`). A feature with neither mark comes from a save before these marks, and keeps working.

export interface BeastPrintings {
  ranger?: number; hunter?: number; beastMaster?: number; beastMastery?: number; petSpecialization?: number;
  companion?: number;
  /** The level 3 feature of the revised subclass, which gives Primal Companion on both routes. */
  heading?: number;
}

/** The Beast Master a class holds: `direct` is the Warcraft Hunter's own, Survival borrows the revised Ranger's. */
export function beastBranch({ level, origin, subclass }: PcClass, printed: BeastPrintings) {
  const parent = origin.catalogId;
  const branch = subclass?.catalogId;
  if (level < 3 || !parent || !branch) return undefined;
  const warcraft = parent === printed.hunter;
  const direct = warcraft && branch === printed.beastMastery;
  return direct || (branch === printed.beastMaster && (warcraft || parent === printed.ranger)) ? { warcraft, direct } : undefined;
}

const givers = (feature: PcFeature) =>
  (feature.source.applied ?? []).flatMap(mark => mark.startsWith(PC_AWARD_MARK) ? [mark.slice(PC_AWARD_MARK.length)] : []);

const rejected = (feature: PcFeature) => !!feature.source.applied?.includes(PC_COPY_MARK);
const unmarked = (feature: PcFeature) => !rejected(feature) && !givers(feature).length;

/**
 * Whether the awards lead from the feature to its class or subclass, also through a feature that granted it. The heading of
 * an earlier save has no mark of its own.
 */
function awarded(build: PcBuild, feature: PcFeature, { heading }: BeastPrintings, seen: readonly string[] = []): boolean {
  const { classId } = feature;
  return !!classId && !rejected(feature) && givers(feature).some(owner => {
    if (owner === `class:${classId}` || owner === `subclass:${classId}`) return true;
    if (!owner.startsWith("feature:")) return false;
    const giver = build.features.find(row => `feature:${row.id}` === owner);
    // The save that made the award judged its giver, so one that outlived it since is still the award.
    if (!giver) return true;
    if (giver.classId !== classId || seen.includes(giver.id)) return false;
    return (unmarked(giver) && giver.source.catalogId === heading) || awarded(build, giver, { heading }, [...seen, feature.id]);
  });
}

/** The class's own copy of the feature, never one added by hand. */
export function beastFeature(build: PcBuild, classId: PcClassId, catalogId: number, printed: BeastPrintings): PcFeature | undefined {
  const held = build.features.filter(row => row.classId === classId && row.source.catalogId === catalogId);
  return held.find(row => awarded(build, row, printed)) ?? held.find(unmarked);
}

/**
 * `build`, a save of `stored`, with a mark on each copy that no award of its class gave: one this save adds, or one left
 * when the award goes or the class reaches the feature. Run before a save's acquisitions, so that they give the award
 * itself, and after them, for what a rejected copy gave.
 */
export function settleBeastAwards(stored: PcBuild | null | undefined, build: PcBuild, printed: BeastPrintings): PcBuild {
  const levels = new Map([[printed.heading, 3], [printed.companion, 3], [printed.petSpecialization, 6]].flatMap(([id, level]) => id ? [[id, level!] as const] : []));
  const added = (row: PcFeature) => !stored?.features.some(held => held.id === row.id && held.source.catalogId === row.source.catalogId);
  /** The copy that works: awarded, or unmarked where the same class had already reached it in the earlier save. */
  const working = (row: PcFeature, catalogId: number) => {
    const entry = build.classes.find(held => held.id === row.classId);
    const before = stored?.classes.find(held => held.id === row.classId);
    const own = entry && before && beastBranch(before, printed) && before.level >= levels.get(catalogId)!
      && before.origin.catalogId === entry.origin.catalogId && before.subclass?.catalogId === entry.subclass?.catalogId
      ? beastFeature(stored!, entry.id, catalogId, printed) : undefined;
    return own?.id === row.id && unmarked(row);
  };
  const marked = build.features.filter(row => {
    const catalogId = row.source.catalogId;
    const level = catalogId === undefined ? undefined : levels.get(catalogId);
    if (catalogId === undefined || level === undefined || rejected(row) || awarded(build, row, printed)) return false;
    if (added(row)) return true;
    // A copy beside the working one does nothing. It is judged once it could take that one's place.
    const entry = build.classes.find(held => held.id === row.classId);
    if (!entry || entry.level < level || !beastBranch(entry, printed)) return false;
    return !working(row, catalogId) && !build.features.some(other => other !== row && other.classId === row.classId && other.source.catalogId === catalogId
      && (awarded(build, other, printed) || working(other, catalogId)));
  });
  if (!marked.length) return build;
  const settled = { ...build, features: build.features.map(row => marked.includes(row)
    ? { ...row, source: { ...row.source, applied: [...row.source.applied ?? [], PC_COPY_MARK] } } : row) };
  // What a copy marked just now gave is judged by it.
  return settleBeastAwards(stored, settled, printed);
}

/** Whether a save adds a linked feature, which could be such a copy. */
export const addsLinkedFeature = (stored: PcBuild | null | undefined, build: PcBuild) => build.features.some(row => row.source.catalogId !== undefined
  && !stored?.features.some(held => held.id === row.id && held.source.catalogId === row.source.catalogId));
