import type { PcAbility, PcBuild, PcLevelRecord, PcPlayState } from "shared/DTO/pcSheets/types.js";

/** 2024 rules: the XP a character needs for each level, index = level - 1. */
export const PC_XP_THRESHOLDS: readonly number[] = [
  0, 300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000,
  85000, 100000, 120000, 140000, 165000, 195000, 225000, 265000, 305000, 355000,
];

/** The level XP alone gives, 1 to 20. */
export function pcLevelForXp(xp: number): number {
  let level = 1;
  PC_XP_THRESHOLDS.forEach((threshold, index) => { if (xp >= threshold) level = index + 1; });
  return level;
}

/** A level's chosen feat is its own feature, even when the same option is held elsewhere. */
export const asiFeatId = (level: number) => `feature-feat-at-level-${level}`;

/** The character level whose improvement a feature with this id was taken for. */
export const asiFeatLevel = (id: string): number | undefined => {
  const level = /^feature-feat-at-level-(\d+)$/.exec(id)?.[1];
  return level === undefined ? undefined : Number(level);
};

/** What the id of a feature picked outside a choice's list starts with (`outsideFeatureId`). */
export const PC_OUTSIDE_PREFIX = "feature-outside-";

/** The sum of the class levels; 0 for a build without classes. */
export const pcTotalLevel = (build: PcBuild): number => build.classes.reduce((sum, entry) => sum + entry.level, 0);

/**
 * The highest total level this character may hold now: the level it has, a GM's grant, and for an XP
 * character the level its XP gives. Level 1 is always available.
 */
export function pcAvailableLevel(build: PcBuild, play: PcPlayState): number {
  const byXp = build.advancement === "xp" ? pcLevelForXp(play.xp) : 0;
  return Math.min(PC_XP_THRESHOLDS.length, Math.max(1, pcTotalLevel(build), play.grantedLevel ?? 0, byXp));
}

/** Every class level must have exactly one record in character-level order. */
export function reconcilePcLevels(build: PcBuild): boolean {
  const records = build.levels ?? [];
  if (records.length !== pcTotalLevel(build)) return false;
  const remaining = new Map(build.classes.map(entry => [entry.id, entry.level]));
  return records.every(({ level, classId }, index) => {
    const left = remaining.get(classId) ?? 0;
    if (level !== index + 1 || left <= 0) return false;
    remaining.set(classId, left - 1);
    return true;
  });
}

/** A level record without its mark for a roll still owed: its hit points are recorded, or counted in a typed maximum. */
export function pcSettledLevel(record: PcLevelRecord): PcLevelRecord {
  const settled = { ...record };
  delete settled.rollOwed;
  delete settled.covered;
  return settled;
}

/** Whether the level's roll is still to be recorded, and counted in no maximum. */
export const pcOwesRoll = (record: PcLevelRecord): boolean => record.rollOwed === true && !record.covered;

/** A kept maximum pays the first level without recording a die. An encounter can leave it genuinely unanswered. */
export const pcKeptFirstMaximum = (build: PcBuild, record: PcLevelRecord): boolean =>
  record.level === 1 && !record.hp && !record.rollOwed && build.startingHitPoints === "keep";

/** A recorded maximum replaces both the classless preference and any earlier hand-entered maximum. */
export function pcWithFirstMaximum(build: PcBuild, keep: boolean): PcBuild {
  if (keep) return { ...build, startingHitPoints: "keep" };
  const next = { ...build };
  delete next.startingHitPoints;
  if (next.customNotes) {
    next.customNotes = next.customNotes.filter(note => note.decision !== "hp");
    if (!next.customNotes.length) delete next.customNotes;
  }
  return next;
}

/** `records` once a whole maximum is typed at level `by`, at the own Constitution `modifier`: it counts each roll still owed. */
export const pcCoveredLevels = (records: readonly PcLevelRecord[], by: number, modifier: number): PcLevelRecord[] =>
  records.map(record => pcOwesRoll(record) && record.level < by ? { ...record, covered: { by, modifier } } : record);

/** The levels of `records` that a total typed at one of the levels `gone` counts. */
export const pcLevelsCoveredBy = (records: readonly PcLevelRecord[], gone: ReadonlySet<number>): PcLevelRecord[] =>
  records.filter(({ covered }) => covered && gone.has(covered.by));

/** `records` once the hit points of the levels `gone` went: what a total typed there counted is owed again. */
export function pcUncoveredLevels(records: readonly PcLevelRecord[], gone: ReadonlySet<number>): PcLevelRecord[] {
  const freed = new Set(pcLevelsCoveredBy(records, gone));
  return records.map(record => freed.has(record) ? { ...pcSettledLevel(record), rollOwed: true } : record);
}

/** The Constitution-free hit points of every level, or undefined when a level has no record or no `hp`. */
export function recordedHitPoints(build: PcBuild, conModifier: number): number | undefined {
  const total = pcTotalLevel(build);
  if (total < 1 || !build.levels || build.levels.length < total) return undefined;
  let sum = 0;
  for (let level = 1; level <= total; level++) {
    const hp = build.levels.find(record => record.level === level)?.hp;
    if (!hp) return undefined;
    sum += Math.max(1, hp.value + conModifier);
  }
  return sum;
}

export const PC_STANDARD_ARRAY: readonly number[] = [15, 14, 13, 12, 10, 8];
export const PC_POINT_BUY_BUDGET = 27;
export const PC_POINT_BUY_MIN = 8;
export const PC_POINT_BUY_MAX = 15;
const POINT_BUY_COSTS = [0, 1, 2, 3, 4, 5, 7, 9];

/** The points one score costs; undefined outside 8 to 15. */
export const pointBuyCost = (score: number): number | undefined =>
  Number.isInteger(score) && score >= PC_POINT_BUY_MIN && score <= PC_POINT_BUY_MAX ? POINT_BUY_COSTS[score - PC_POINT_BUY_MIN] : undefined;

/** The points a set of scores spends; undefined when one is outside the range. */
export function pointBuyTotal(scores: Record<PcAbility, number>): number | undefined {
  let sum = 0;
  for (const score of Object.values(scores)) {
    const cost = pointBuyCost(score);
    if (cost === undefined) return undefined;
    sum += cost;
  }
  return sum;
}
