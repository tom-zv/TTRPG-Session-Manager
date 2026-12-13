import type { PcCatalogImportRow } from "./pc-catalog-converter.js";
import { asArray, isRecord } from "./primitives.js";
import type { UpstreamRecord } from "./copy.js";

/**
 * Optional-feature progressions (`optionalfeatureProgression`) and the static `options` lists that repeat them.
 *
 * A class or subclass states how many optional features of a family it has at each level (Battle Master: MV:B,
 * 3/5/7/9 at 3/7/10/15). One of its features often lists the same family as a counted `options` entry at the same
 * level (Maneuver Options, choose 3). Both used to become choices, so the player answered the same decision twice.
 * The progression is the one answer: it carries every later level, and each pick becomes a held feature. A listed
 * duplicate keeps its text and its links, as mentions, and asks and grants nothing.
 */

/** One `progression` entry: the level it is reached at (`"*"`: once, with no level) and the total by then. */
export interface ProgressionStep {
  atLevel: string;
  level?: number;
  total?: number;
}

const wholeNumber = (value: unknown, min: number, max = 255): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : undefined;

/** The steps of a progression, as an array by level from 1 or a record keyed by level. */
export function progressionSteps(progression: unknown): ProgressionStep[] {
  const entries = Array.isArray(progression)
    ? progression.map((count: unknown, offset: number) => [String(offset + 1), count] as const)
    : isRecord(progression) ? Object.entries(progression) : [];
  return entries.map(([atLevel, count]) => ({ atLevel, level: wholeNumber(Number(atLevel), 1, 20), total: wholeNumber(count, 0) }));
}

/**
 * The optional features a progression grants outright at a level (`required`, the 2014 Way of the Four Elements'
 * Elemental Attunement at 3). They count towards that level's total: the player picks the rest.
 */
export function requiredByLevel(group: UpstreamRecord): Map<number, string[]> {
  const required = new Map<number, string[]>();
  if (!isRecord(group.required)) return required;
  for (const [atLevel, uids] of Object.entries(group.required)) {
    const level = wholeNumber(Number(atLevel), 1, 20);
    const list = asArray(uids).filter((uid): uid is string => typeof uid === "string" && uid.trim() !== "");
    if (level !== undefined && list.length) required.set(level, list);
  }
  return required;
}

/** How many optional features a group adds at one level, the required ones included. */
function gainedAt(group: UpstreamRecord, level: number): number {
  let previous = 0;
  for (const step of progressionSteps(group.progression)) {
    if (step.atLevel === "*" || step.level === undefined || step.total === undefined) continue;
    if (step.level === level) return step.total - previous;
    previous = step.total;
  }
  return 0;
}

/** An `options` entry of a feature whose every entry is a linked option: the positions of those links. */
export interface OptionList {
  /** The key of the choice the entry became (`options-…`): a catalog choice when counted, otherwise a manual one. */
  key: string;
  count?: number;
  positions: number[];
}

/** Who reaches a feature: an owner's progression at a level, or something that is not a class or subclass progression. */
type Reach = { owner: PcCatalogImportRow; level: number } | { owner?: undefined };

const OWNER_KINDS = new Set(["class", "subclass"]);
const FEATURE_KINDS = new Set(["classFeature", "subclassFeature"]);
const GIVING = new Set(["progression", "feature", "grant"]);

/**
 * Removes each listed `options` choice that only repeats an optional-feature progression, and turns its links into
 * mentions so the feature no longer grants every listed option. A list is a duplicate when every class or subclass
 * that reaches its feature does so through its own progression at a level where one of its optional-feature groups:
 * - covers the family of every listed option (each listed option is in the plan and is an optional feature), and
 * - adds exactly the list's count there, its required grants included (a counted list), or
 * - the list has no count: it only adds options to that family (Tasha's Maneuver Options), which creates no obligation.
 * Anything else that reaches the feature (a feat, an option outside any progression), a list naming an option the
 * plan lacks, a different count, level or family, keeps the list as it was.
 */
export function consolidateOptionalProgressions(
  rows: readonly PcCatalogImportRow[],
  groupsOf: (row: PcCatalogImportRow) => readonly UpstreamRecord[],
  listsOf: ReadonlyMap<string, readonly OptionList[]>,
): void {
  const byKey = new Map(rows.map(row => [row.key, row]));
  const referrers = new Map<string, Array<{ row: PcCatalogImportRow; relation: string; level?: number }>>();
  for (const row of rows) {
    for (const reference of row.references) {
      if (!GIVING.has(reference.relation)) continue;
      const list = referrers.get(reference.target.key) ?? [];
      if (!list.length) referrers.set(reference.target.key, list);
      list.push({ row, relation: reference.relation, level: reference.level });
    }
  }

  const reaches = new Map<string, Reach[]>();
  const reachesOf = (key: string, visiting = new Set<string>()): Reach[] => {
    const known = reaches.get(key);
    if (known) return known;
    if (visiting.has(key)) return [{}];
    visiting.add(key);
    const found: Reach[] = [];
    for (const { row, relation, level } of referrers.get(key) ?? []) {
      if (OWNER_KINDS.has(row.kind) && relation === "progression" && level !== undefined) found.push({ owner: row, level });
      else if (FEATURE_KINDS.has(row.kind) && relation === "feature") {
        const outer = reachesOf(row.key, visiting);
        found.push(...(outer.length ? outer : [{}]));
      } else found.push({});
    }
    visiting.delete(key);
    reaches.set(key, found);
    return found;
  };

  for (const feature of rows) {
    const lists = listsOf.get(feature.key);
    if (!lists?.length || !FEATURE_KINDS.has(feature.kind)) continue;
    const featureReaches = reachesOf(feature.key);
    if (!featureReaches.length) continue;
    for (const list of lists) {
      const targets = list.positions.map(position => byKey.get(feature.references[position]?.target.key ?? ""));
      if (!targets.length || targets.some(target => target?.kind !== "optionalFeature")) continue;
      const verified = featureReaches.every(reach => reach.owner !== undefined && groupsOf(reach.owner).some(group => {
        const families = asArray(group.featureType).filter((family): family is string => typeof family === "string");
        const covers = targets.every(target => target!.families.some(family => families.includes(family)));
        return covers && (list.count === undefined || gainedAt(group, reach.level) === list.count);
      }));
      if (!verified) continue;
      feature.content.choices = feature.content.choices.filter(choice => choice.key !== list.key);
      for (const position of list.positions) feature.references[position] = { relation: "mention", target: feature.references[position].target };
    }
  }
}
