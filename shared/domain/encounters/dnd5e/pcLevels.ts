import type { PcAbility, PcBuild, PcLevelRecord, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "./pcSheet.js";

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

/** The sum of the class levels; 0 for a build without classes. */
export const pcTotalLevel = (build: PcBuild): number => build.classes.reduce((sum, entry) => sum + entry.level, 0);

/**
 * The highest total level this character may hold now: the level it has, a GM's grant, and for an XP
 * character the level its XP gives. Level 1 is always available.
 */
export function pcAvailableLevel(build: PcBuild, play: PcPlayState): number {
  const byXp = build.advancement === "xp" ? pcLevelForXp(play.xp) : 0;
  return Math.min(PC_LIMITS.level, Math.max(1, pcTotalLevel(build), play.grantedLevel ?? 0, byXp));
}

/**
 * The longest valid run of level records: it ends at the total level, each level once, each class a
 * class of the build with no more records than levels. Returns the same build when nothing changes.
 */
export function reconcilePcLevels(build: PcBuild): PcBuild {
  if (!build.levels) return build;
  const total = pcTotalLevel(build);
  const levelsOf = new Map(build.classes.map(entry => [entry.id, entry.level]));
  const counts = new Map<string, number>();
  const run: PcLevelRecord[] = [];
  // Walk down from the total level; the run ends at the first level without a usable record.
  for (let level = total; level >= 1; level--) {
    const record = build.levels.find(entry => entry.level === level);
    if (!record) break;
    const have = counts.get(record.classId) ?? 0;
    if (have >= (levelsOf.get(record.classId) ?? 0)) break;
    counts.set(record.classId, have + 1);
    run.unshift(record);
  }
  if (run.length === build.levels.length && run.every((record, index) => record === build.levels?.[index])) return build;
  const rest = { ...build };
  delete rest.levels;
  return run.length > 0 ? { ...rest, levels: run } : rest;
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
