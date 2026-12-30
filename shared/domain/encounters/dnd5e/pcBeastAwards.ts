import type { PcBuild, PcClass, PcClassId, PcFeature } from "shared/DTO/pcSheets/types.js";
import { PC_AWARD_MARK, PC_COPY_MARK } from "./pcAcquire/marks.js";

// Primal Companion, Pet Specialization and the Winter Walker's Hunter's Rime and Frozen Haunt work only as the award of their class. The server marks what an owner gives
// (`award.<owner>`). A save marks each other linked copy (`copy.`), which then never works and never counts as the award
// (`resolveAcquirePlan`). A feature with neither mark comes from a save before these marks, and keeps working.
// The 2014 Beast Master's level 3 feature asks for Ranger's Companion or its replacement. The server records that pick on the
// feature it gave (`from`), which proves it as an award mark does.

export interface BeastPrintings {
  ranger?: number; hunter?: number; beastMaster?: number; beastMastery?: number; petSpecialization?: number;
  companion?: number; training?: number; fury?: number; share?: number; foeSlayer?: number;
  drakewarden?: number; drakeHeading?: number; drake?: number; fang?: number; breath?: number; perfected?: number;
  /** The level 3 feature of the revised subclass, which gives Primal Companion on both routes. */
  heading?: number;
  /** The 2014 subclass on loan to a revised parent, its level 3 feature, and the two companions that one chooses between. */
  olderBeastMaster?: number; olderHeading?: number; bond?: number; olderCompanion?: number;
  olderTraining?: number; olderFury?: number; olderShare?: number;
  /** The revised Ranger and the classes of Azeroth on its progression. */
  classes?: ReadonlySet<number>;
  /** The FRHoF subclass, its level 3 feature, and the two features that change a cast of Hunter's Mark. */
  winterWalker?: number; winterHeading?: number; rime?: number; haunt?: number;
}

const OLDER_CHOICE = "replaces-ranger-s-companion";

/** The Beast Master a class holds: `direct` is the Warcraft Hunter's own, Survival borrows the revised Ranger's. `older`: the
 * 2014 one, which either parent borrows. */
export function beastBranch({ level, origin, subclass }: PcClass, printed: BeastPrintings) {
  const parent = origin.catalogId;
  const branch = subclass?.catalogId;
  if (level < 3 || !parent || !branch) return undefined;
  const warcraft = parent === printed.hunter;
  const direct = warcraft && branch === printed.beastMastery;
  const older = branch === printed.olderBeastMaster;
  return direct || ((older || branch === printed.beastMaster) && (warcraft || parent === printed.ranger)) ? { warcraft, direct, older } : undefined;
}

/** Whether a class holds the Winter Walker: a Ranger's own, or the one that a class of Azeroth borrows. */
export const winterBranch = ({ level, origin, subclass }: PcClass, printed: BeastPrintings) => level >= 3 && printed.winterWalker !== undefined
  && subclass?.catalogId === printed.winterWalker && origin.catalogId !== undefined && !!printed.classes?.has(origin.catalogId);

export const isDrakewarden = ({ level, origin, subclass }: PcClass, printed: BeastPrintings) =>
  level >= 3 && !!printed.drakewarden && subclass?.catalogId === printed.drakewarden
  && !!origin.catalogId && (origin.catalogId === printed.ranger || origin.catalogId === printed.hunter);

const givers = ({ source, from }: PcFeature): string[] => [
  ...(source.applied ?? []).flatMap(mark => mark.startsWith(PC_AWARD_MARK) ? [mark.slice(PC_AWARD_MARK.length)] : []),
  ...(from?.choice.startsWith(OLDER_CHOICE) ? [from.ref] : []),
];

const rejected = (feature: PcFeature) => !!feature.source.applied?.includes(PC_COPY_MARK);
const unmarked = (feature: PcFeature) => !rejected(feature) && !givers(feature).length;

/**
 * Whether the awards lead from the feature to its class or subclass, also through a feature that granted it. The heading of
 * an earlier save has no mark of its own.
 */
function awarded(build: PcBuild, feature: PcFeature, printed: BeastPrintings, seen: readonly string[] = []): boolean {
  const { classId } = feature;
  return !!classId && !rejected(feature) && givers(feature).some(owner => {
    if (owner === `class:${classId}` || owner === `subclass:${classId}`) return true;
    if (!owner.startsWith("feature:")) return false;
    const giver = build.features.find(row => `feature:${row.id}` === owner);
    // The save that made the award judged its giver, so one that outlived it since is still the award.
    if (!giver) return true;
    if (giver.classId !== classId || seen.includes(giver.id)) return false;
    const linked = giver.source.catalogId;
    return (unmarked(giver) && linked !== undefined && [printed.heading, printed.olderHeading, printed.winterHeading, printed.drakeHeading].includes(linked))
      || awarded(build, giver, printed, [...seen, feature.id]);
  });
}

/** The class's own copy of the feature, never one added by hand. */
export function beastFeature(build: PcBuild, classId: PcClassId, catalogId: number, printed: BeastPrintings): PcFeature | undefined {
  const held = build.features.filter(row => row.classId === classId && row.source.catalogId === catalogId);
  return held.find(row => awarded(build, row, printed)) ?? held.find(unmarked);
}

/** The one companion of a 2014 Beast Master. The answer of its level 3 feature decides. A save without the answer has the one it
 * holds, and neither when it holds both. */
export function olderCompanion(build: PcBuild, classId: PcClassId, printed: BeastPrintings) {
  const { olderHeading, bond, olderCompanion: replacement } = printed;
  const held = ([["phb", bond], ["tce", replacement]] as const).flatMap(([printing, id]) => {
    const feature = id === undefined ? undefined : beastFeature(build, classId, id, printed);
    return feature ? [{ printing, feature }] : [];
  });
  const heading = olderHeading === undefined ? undefined : beastFeature(build, classId, olderHeading, printed);
  const answer = heading?.choices.find(choice => choice.key.split(".").includes(OLDER_CHOICE))?.selections[0]?.key;
  if (answer) return held.find(row => row.printing === (answer === "printed" ? "phb" : "tce"));
  return held.length === 1 ? held[0] : undefined;
}

/**
 * `build`, a save of `stored`, with a mark on each copy that no award of its class gave: one this save adds, or one left
 * when the award goes or the class reaches the feature. Run before a save's acquisitions, so that they give the award
 * itself, and after them, for what a rejected copy gave.
 */
export function settleBeastAwards(stored: PcBuild | null | undefined, build: PcBuild, printed: BeastPrintings): PcBuild {
  const levels = new Map([[printed.heading, 3], [printed.companion, 3], [printed.training, 7], [printed.fury, 11], [printed.share, 15], [printed.petSpecialization, 6],
    [printed.olderHeading, 3], [printed.bond, 3], [printed.olderCompanion, 3],
    [printed.olderTraining, 7], [printed.olderFury, 11], [printed.olderShare, 15],
    [printed.drakeHeading, 3], [printed.drake, 3], [printed.fang, 7], [printed.breath, 11], [printed.perfected, 15],
    [printed.winterHeading, 3], [printed.rime, 3], [printed.haunt, 15]].flatMap(([id, level]) => id ? [[id, level!] as const] : []));
  const winter = new Set([printed.winterHeading, printed.rime, printed.haunt]);
  const drake = new Set([printed.drakeHeading, printed.drake, printed.fang, printed.breath, printed.perfected]);
  const holds = (entry: PcClass, catalogId: number) => {
    if (winter.has(catalogId)) return winterBranch(entry, printed);
    if (drake.has(catalogId)) return isDrakewarden(entry, printed);
    return !!beastBranch(entry, printed);
  };
  const added = (row: PcFeature) => !stored?.features.some(held => held.id === row.id && held.source.catalogId === row.source.catalogId);
  /** The copy that works: awarded, or unmarked where the same class had already reached it in the earlier save. */
  const working = (row: PcFeature, catalogId: number) => {
    const entry = build.classes.find(held => held.id === row.classId);
    const before = stored?.classes.find(held => held.id === row.classId);
    const own = entry && before && holds(before, catalogId) && before.level >= levels.get(catalogId)!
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
    if (!entry || entry.level < level || !holds(entry, catalogId)) return false;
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
