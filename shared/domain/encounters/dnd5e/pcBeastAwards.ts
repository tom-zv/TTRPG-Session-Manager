import type { PcBuild, PcClass, PcClassId, PcFeature } from "shared/DTO/pcSheets/types.js";
import { PC_AWARD_MARK, PC_COPY_MARK } from "./pcAcquire/marks.js";

// Primal Companion and Pet Specialization work only as the award of their class. The server marks what an owner gives
// (`award.<owner>`), and a save marks a linked copy that no owner gave (`copy.`). A feature with neither mark comes from a
// save before award marks existed, and keeps working.

export interface BeastPrintings { ranger?: number; hunter?: number; beastMaster?: number; companion?: number; beastMastery?: number; petSpecialization?: number }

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

/** Whether the awards lead from the feature to its class or subclass, also through a feature that granted it. */
function awarded(build: PcBuild, feature: PcFeature, classId: PcClassId, seen: readonly string[] = []): boolean {
  return givers(feature).some(owner => {
    if (owner === `class:${classId}` || owner === `subclass:${classId}`) return true;
    if (!owner.startsWith("feature:")) return false;
    const giver = build.features.find(row => `feature:${row.id}` === owner);
    // Only the server writes the mark, so a feature that outlived its giver is still the one the class was given.
    return !giver || (giver.classId === classId && !seen.includes(giver.id) && awarded(build, giver, classId, [...seen, feature.id]));
  });
}

const copies = (build: PcBuild, classId: PcClassId, catalogId: number) =>
  build.features.filter(row => row.classId === classId && row.source.catalogId === catalogId);

/** The class's own copy of the feature, never one added by hand. */
export function beastFeature(build: PcBuild, classId: PcClassId, catalogId: number): PcFeature | undefined {
  const held = copies(build, classId, catalogId);
  return held.find(row => awarded(build, row, classId))
    ?? held.find(row => !givers(row).length && !row.source.applied?.includes(PC_COPY_MARK));
}

/**
 * `build`, a save of `stored`, with a mark on each copy that no award gave, before it can pass for an earlier save's. A
 * class that reaches the feature in this save while a copy is held gets no second one, so that copy becomes its award.
 */
export function settleBeastAwards(stored: PcBuild | null | undefined, build: PcBuild, printed: BeastPrintings): PcBuild {
  const marks = new Map<PcFeature, string>();
  for (const entry of build.classes) {
    const branch = beastBranch(entry, printed);
    if (!branch) continue;
    const before = stored?.classes.find(row => row.id === entry.id);
    const continued = before && before.origin.catalogId === entry.origin.catalogId && before.subclass?.catalogId === entry.subclass?.catalogId;
    for (const [catalogId, level] of [[printed.companion, 3], [branch.direct ? printed.petSpecialization : undefined, 6]] as const) {
      if (catalogId === undefined || entry.level < level) continue;
      const held = copies(build, entry.id, catalogId);
      if (!held.length || held.some(row => awarded(build, row, entry.id))) continue;
      if (!continued || before.level < level) {
        marks.set(held[0], `${PC_AWARD_MARK}subclass:${entry.id}`);
        continue;
      }
      const own = stored && beastFeature(stored, entry.id, catalogId)?.id;
      for (const row of held) if (row.id !== own && !row.source.applied?.includes(PC_COPY_MARK)) marks.set(row, PC_COPY_MARK);
    }
  }
  if (!marks.size) return build;
  return { ...build, features: build.features.map(row => {
    const mark = marks.get(row);
    const kept = row.source.applied?.filter(held => held !== PC_COPY_MARK) ?? [];
    return mark ? { ...row, source: { ...row.source, applied: [...kept, mark] } } : row;
  }) };
}
