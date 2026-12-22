import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcOrigin, PcOriginScores } from "shared/DTO/pcSheets/types.js";
import { pcCappedPoints } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { PC_POINT_BUY_BUDGET, PC_POINT_BUY_MAX, PC_POINT_BUY_MIN, PC_STANDARD_ARRAY, pointBuyCost } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { ABILITY_KEYS } from "shared/domain/encounters/dnd5e/playerCharacter.js";

// The Origin stop's ability scores (design §3.2): six base scores chosen by one of three methods, and
// the totals the entity keeps, which add every increase the build applied.

export type ScoreMethod = PcOriginScores["method"];
export type Scores = Record<PcAbility, number>;
/** The base scores as placed so far; a missing one is not placed yet. */
export type ScoresDraft = { method: ScoreMethod; base: Partial<Scores> };

export const NO_INCREASES: Scores = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
/** A rolled or given score. */
export const MANUAL_SCORE = { min: 3, max: 20 } as const;

export const scoreModifier = (score: number) => Math.floor((score - 10) / 2);
const mapScores = (value: (ability: PcAbility) => number): Scores =>
  Object.fromEntries(ABILITY_KEYS.map(ability => [ability, value(ability)])) as Scores;

/** The score a new character's entity holds before any is chosen. */
const UNSET_SCORE = 10;

/**
 * The scores as the character holds them: the stored method and base, or for a character without
 * them (scores typed before the Origin stop, D5) rolled or given, with the build's increases taken off.
 * A character whose scores were never set (every base the default 10) starts on the standard array with
 * nothing placed (N16).
 */
export function readScores(build: PcBuild, scores: Scores, held: Scores): ScoresDraft {
  if (build.originScores) return { method: build.originScores.method, base: { ...build.originScores.base } };
  const base = mapScores(ability => scores[ability] - held[ability]);
  if (ABILITY_KEYS.every(ability => base[ability] === UNSET_SCORE)) return { method: "array", base: {} };
  return { method: "manual", base };
}

/**
 * Whether the scores are chosen in full (N5): every standard array value placed, every point-buy point
 * spent, or six rolled or given scores in range. `left` is what still waits, in words, when they are not.
 */
export function scoresProgress(draft: ScoresDraft): { complete: boolean; left?: string } {
  switch (draft.method) {
    case "array": {
      const placed = ABILITY_KEYS.filter(ability => draft.base[ability] !== undefined).length;
      return placed === ABILITY_KEYS.length ? { complete: true } : { complete: false, left: `${placed} of ${ABILITY_KEYS.length} placed` };
    }
    case "pointBuy": {
      const left = pointBuyLeft(draft);
      return left === 0 ? { complete: true } : { complete: false, left: left > 0 ? `${left} ${left === 1 ? "point" : "points"} left` : "Over budget" };
    }
    case "manual":
      return scoresIssue(draft) === undefined ? { complete: true } : { complete: false, left: "Not every score typed" };
  }
}

/** The array values not placed yet, each once. */
function arrayLeft(base: Partial<Scores>): number[] {
  const left = [...PC_STANDARD_ARRAY];
  for (const ability of ABILITY_KEYS) {
    const index = base[ability] === undefined ? -1 : left.indexOf(base[ability]);
    if (index >= 0) left.splice(index, 1);
  }
  return left;
}

/** What `ability` can take under the standard array: its own value and those not placed, highest first. */
export function arrayChoices(draft: ScoresDraft, ability: PcAbility): number[] {
  const own = draft.base[ability];
  return [...new Set([...arrayLeft(draft.base), ...(own === undefined ? [] : [own])])].sort((a, b) => b - a);
}

/** Point-buy points not spent; a score outside 8–15 counts as 8. */
export function pointBuyLeft(draft: ScoresDraft): number {
  return ABILITY_KEYS.reduce((left, ability) => left - (pointBuyCost(draft.base[ability] ?? PC_POINT_BUY_MIN) ?? 0), PC_POINT_BUY_BUDGET);
}

/**
 * Places one score. The array refuses a value it does not have left and point buy one outside 8–15
 * or over the budget (the draft comes back unchanged); rolled or given takes any whole number and
 * `scoresIssue` says when it is out of range.
 */
export function assignScore(draft: ScoresDraft, ability: PcAbility, value: number | undefined): ScoresDraft {
  const next = { ...draft, base: { ...draft.base, [ability]: value } };
  if (value === undefined) {
    if (draft.method === "pointBuy") return draft;
    delete next.base[ability];
    return next;
  }
  if (!Number.isInteger(value)) return draft;
  if (draft.method === "array" && !arrayChoices(draft, ability).includes(value)) return draft;
  if (draft.method === "pointBuy" && (pointBuyCost(value) === undefined || pointBuyLeft(next) < 0)) return draft;
  return next;
}

/** Another method, keeping each score that still fits it, in ability order. */
export function switchMethod(draft: ScoresDraft, method: ScoreMethod): ScoresDraft {
  if (method === draft.method) return draft;
  const start: ScoresDraft = method === "pointBuy" ? { method, base: mapScores(() => PC_POINT_BUY_MIN) } : { method, base: {} };
  return ABILITY_KEYS.reduce((next, ability) => {
    const value = draft.base[ability];
    if (value === undefined) return next;
    if (method === "pointBuy" && (value < PC_POINT_BUY_MIN || value > PC_POINT_BUY_MAX)) return next;
    return assignScore(next, ability, value);
  }, start);
}

/** Why the scores cannot be saved yet, or undefined. */
export function scoresIssue(draft: ScoresDraft): string | undefined {
  switch (draft.method) {
    case "array":
      return arrayLeft(draft.base).length > 0 ? "Place all six standard array scores." : undefined;
    case "pointBuy":
      return pointBuyLeft(draft) < 0 ? `Point buy spends at most ${PC_POINT_BUY_BUDGET} points.` : undefined;
    case "manual":
      return ABILITY_KEYS.every(ability => {
        const value = draft.base[ability];
        return value !== undefined && value >= MANUAL_SCORE.min && value <= MANUAL_SCORE.max;
      }) ? undefined : `Each score is a whole number from ${MANUAL_SCORE.min} to ${MANUAL_SCORE.max}.`;
  }
}

/** The six base scores once every one is placed. */
export const placedScores = (draft: ScoresDraft): Scores | undefined =>
  ABILITY_KEYS.every(ability => draft.base[ability] !== undefined) ? draft.base as Scores : undefined;

/** Base plus increases, within the entity's 1–30. */
export const finalScores = (base: Scores, increases: Scores): Scores =>
  mapScores(ability => Math.min(30, Math.max(1, base[ability] + increases[ability])));

const abilityOf = (value: string | undefined): PcAbility | undefined => ABILITY_KEYS.find(key => key === value?.trim().toLowerCase().slice(0, 3));

/** Adds what one origin's `applied` marks stand for, read from its catalog option (unread: nothing). */
function addMarkedIncreases(increases: Scores, origin: PcOrigin, option: PcCatalogOptionDetail | undefined) {
  if (!option) return;
  const marks = origin.applied ?? [];
  for (const mark of marks) {
    const fixed = /^fixed\.(\w+)$/.exec(mark);
    if (fixed) {
      const ability = abilityOf(fixed[1]);
      if (ability) increases[ability] += pcCappedPoints(marks, ability)
        ?? (option.metadata.abilityIncreases ?? []).reduce((sum, entry) => abilityOf(entry.ability) === ability ? sum + entry.amount : sum, 0);
      continue;
    }
    const picked = /^choice\.(.+)\.(\w+)$/.exec(mark);
    const ability = abilityOf(picked?.[2]);
    const choice = picked ? option.choices.find(entry => entry.key === picked[1]) : undefined;
    if (!ability || !picked || !choice) continue;
    if (choice.kind === "ability") increases[ability] += choice.amount ?? 1;
    else if (choice.kind === "weightedAbility") {
      const ofChoice = marks.filter(entry => entry.startsWith(`choice.${picked[1]}.`));
      const weights = choice.distributions.find(distribution => distribution.length === ofChoice.length) ?? [];
      increases[ability] += weights[ofChoice.indexOf(mark)] ?? 1;
    }
  }
}

/**
 * The increases the build's origins and features applied, read from their `applied` marks and the
 * catalog options that gave them (`needed`). A fixed increase has its amount in the option, or beside its mark when a
 * maximum cut it short; a split
 * gives its weights in the order the abilities were chosen. An option not read yet counts nothing.
 * A background's custom increases are counted once, from the background itself (they have no mark).
 */
export function heldIncreases(build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): { increases: Scores; needed: number[] } {
  const origins: (PcOrigin | undefined)[] = [
    build.species, build.background,
    ...build.classes.flatMap(entry => [entry.origin, entry.subclass]),
    ...build.features.map(feature => feature.source),
  ];
  const increases = { ...NO_INCREASES };
  for (const { ability, amount } of build.background?.custom?.abilities ?? []) increases[ability] += amount;
  const needed: number[] = [];
  for (const origin of origins) {
    if (!origin?.applied?.some(mark => mark.startsWith("fixed.") || mark.startsWith("choice.")) || origin.catalogId === undefined) continue;
    needed.push(origin.catalogId);
    addMarkedIncreases(increases, origin, options.get(origin.catalogId));
  }
  return { increases, needed: [...new Set(needed)] };
}

/**
 * What the held background added to the scores: its custom increases and those its marks stand for. The tiles
 * of its increases preview from the scores without them (N7), as Any ability replaces both.
 */
export function backgroundIncreases(build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): Scores {
  const increases = { ...NO_INCREASES };
  const background = build.background;
  if (!background) return increases;
  for (const { ability, amount } of background.custom?.abilities ?? []) increases[ability] += amount;
  if (background.catalogId !== undefined) addMarkedIncreases(increases, background, options.get(background.catalogId));
  return increases;
}
