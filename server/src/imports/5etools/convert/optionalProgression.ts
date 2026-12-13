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

const familiesOf = (group: UpstreamRecord) => asArray(group.featureType).filter((family): family is string => typeof family === "string");
/** A group as the audit names it: its name and its families. */
const groupName = (group: UpstreamRecord) => `${typeof group.name === "string" ? group.name : ""} [${familiesOf(group).join(", ")}]`;

/** An `options` entry of a feature whose every entry is a linked option: the positions of those links. */
export interface OptionList {
  /** The key of the choice the entry became (`options-…`): a catalog choice when counted, otherwise a manual one. */
  key: string;
  count?: number;
  positions: number[];
}

/** One list an owner's progression group repeats at a level, as the audit names it (by import keys). */
export interface ProgressionListMatch {
  owner: string;
  feature: string;
  list: string;
  group: string;
  level: number;
  /** Absent: an uncounted list that only adds options to the family (Tasha's Maneuver Options). */
  count?: number;
}

const auditKey = ({ owner, feature, list, group, level }: ProgressionListMatch) => `${owner} > ${feature} > ${list} = ${group} @${level}`;
const audit = (entries: ReadonlyArray<readonly [owner: string, feature: string, list: string, group: string, level: number]>) =>
  new Set(entries.map(([owner, feature, list, group, level]) => auditKey({ owner, feature, list, group, level })));

/**
 * The duplicates confirmed against the pinned 5etools data (step 05's enumeration): owner printing, the feature
 * that shows the list, the list, the owner's progression group and the level. A list that matches a progression
 * by count, family and level but is not named here keeps its own choice: another list of the same family on the
 * same feature or level (a separately named drill) is an independent decision.
 */
const AUDITED_DUPLICATES = audit([
  ["class:warlock|wow", "classFeature:eldritch invocation options|warlock|xphb|1|xphb", "options-2", "Eldritch Invocations [EI]", 1],
  ["class:warlock|xphb", "classFeature:eldritch invocation options|warlock|xphb|1|xphb", "options-2", "Eldritch Invocations [EI]", 1],
  ["class:fighter|phb", "classFeature:fighting style|fighter|phb|1|phb", "options-2", "Fighting Style [FS:F]", 1],
  ["class:paladin|phb", "classFeature:fighting style|paladin|phb|2|phb", "options-2", "Fighting Style [FS:P]", 2],
  ["class:ranger|phb", "classFeature:fighting style|ranger|phb|2|phb", "options-2", "Fighting Style [FS:R]", 2],
  ["class:evoker|wow", "classFeature:metamagic options|sorcerer|xphb|2|xphb", "options-2", "Metamagic [MM]", 2],
  ["class:sorcerer|xphb", "classFeature:metamagic options|sorcerer|xphb|2|xphb", "options-2", "Metamagic [MM]", 2],
  ["class:sorcerer|phb", "classFeature:metamagic|sorcerer|phb|3|phb", "options-3", "Metamagic [MM]", 3],
  ["class:warlock|phb", "classFeature:pact boon|warlock|phb|3|phb", "options-2", "Pact Boon [PB]", 3],
  ["subclass:arcane archer|fighter|phb|xge", "subclassFeature:arcane shot options|fighter|phb|arcane archer|xge|3|xge", "options-4", "Arcane Shots [AS]", 3],
  ["subclass:arcane archer|fighter|xphb|xge", "subclassFeature:arcane shot options|fighter|phb|arcane archer|xge|3|xge", "options-4", "Arcane Shots [AS]", 3],
  ["subclass:arcane archer|fighter|xphb|au", "subclassFeature:arcane shot options|fighter|xphb|arcane archer|au|3|au", "options-2", "Arcane Shots [AS]", 3],
  ["subclass:four elements|monk|phb|phb", "subclassFeature:elemental disciplines|monk|phb|four elements|phb|3|phb", "options-2", "Elemental Disciplines [ED]", 3],
  ["subclass:four elements|monk|xphb|phb", "subclassFeature:elemental disciplines|monk|phb|four elements|phb|3|phb", "options-2", "Elemental Disciplines [ED]", 3],
  ["subclass:swords|bard|phb|xge", "subclassFeature:fighting style|bard|phb|swords|xge|3|xge", "options-2", "Fighting Style [FS:B]", 3],
  ["subclass:swords|bard|xphb|xge", "subclassFeature:fighting style|bard|phb|swords|xge|3|xge", "options-2", "Fighting Style [FS:B]", 3],
  ["subclass:battle master|fighter|xphb|xphb", "subclassFeature:maneuver options|fighter|xphb|battle master|xphb|3|xphb", "options-2", "Maneuvers [MV:B]", 3],
  ["subclass:battle master|warrior|wow|wow", "subclassFeature:maneuver options|fighter|xphb|battle master|xphb|3|xphb", "options-2", "Maneuvers [MV:B]", 3],
  ["subclass:battle master|fighter|phb|phb", "subclassFeature:maneuvers|fighter|phb|battle master|phb|3|phb", "options-2", "Maneuvers [MV:B]", 3],
  ["subclass:battle master|fighter|xphb|phb", "subclassFeature:maneuvers|fighter|phb|battle master|phb|3|phb", "options-2", "Maneuvers [MV:B]", 3],
  ["subclass:rune knight|fighter|phb|tce", "subclassFeature:rune carver|fighter|phb|rune knight|tce|3|tce", "options-6", "Runes [RN]", 3],
  ["subclass:rune knight|fighter|xphb|tce", "subclassFeature:rune carver|fighter|phb|rune knight|tce|3|tce", "options-6", "Runes [RN]", 3],
]);

/** The uncounted lists confirmed as additions to a family the owner already picks from at that level. */
const AUDITED_EXPANSIONS = audit([
  ["class:sorcerer|phb", "classFeature:metamagic options|sorcerer|phb|3|tce", "options-3", "Metamagic [MM]", 3],
  ["subclass:battle master|fighter|phb|phb", "subclassFeature:maneuver options|fighter|phb|battle master|phb|3|tce", "options-3-entries-1", "Maneuvers [MV:B]", 3],
  ["subclass:battle master|fighter|xphb|phb", "subclassFeature:maneuver options|fighter|phb|battle master|phb|3|tce", "options-3-entries-1", "Maneuvers [MV:B]", 3],
]);

/** Who reaches a feature: an owner's progression at a level, or something that is not a class or subclass progression. */
type Reach = { owner: PcCatalogImportRow; level: number } | { owner?: undefined };

const OWNER_KINDS = new Set(["class", "subclass"]);
const FEATURE_KINDS = new Set(["classFeature", "subclassFeature"]);
const GIVING = new Set(["progression", "feature", "grant"]);

export interface ProgressionInputs {
  /** The planned rows. Only these change. */
  rows: readonly PcCatalogImportRow[];
  /**
   * The rows of the resolved input the plan leaves out (excluded or pruned owners and features), normalized the same
   * way. A narrow upsert must not change a shared feature that an owner outside the plan still reaches.
   */
  outside: () => readonly PcCatalogImportRow[];
  groupsOf: (row: PcCatalogImportRow) => readonly UpstreamRecord[];
  listsOf: ReadonlyMap<string, readonly OptionList[]>;
  /** The import key of an optional feature named by a `required` uid. */
  keyOf: (uid: string) => string | undefined;
}

/** The import keys of a group's required optional features at one level, or at any level. */
function requiredKeys(group: UpstreamRecord, keyOf: (uid: string) => string | undefined, level?: number): Set<string> {
  const keys = new Set<string>();
  for (const [at, uids] of requiredByLevel(group)) {
    if (level !== undefined && at !== level) continue;
    for (const uid of uids) {
      const key = keyOf(uid);
      if (key) keys.add(key);
    }
  }
  return keys;
}

/**
 * The lists each owner's progression group repeats by count (or, uncounted, only extends at a level it picks at),
 * family and level: every listed option is a planned optional feature of the group's families, or is the group's own
 * required option at that level even when the plan lacks it. Returned per reach, without the audit.
 */
export function matchProgressionList(
  owner: PcCatalogImportRow, level: number, feature: PcCatalogImportRow, list: OptionList,
  planned: ReadonlyMap<string, PcCatalogImportRow>, inputs: Pick<ProgressionInputs, "groupsOf" | "keyOf">,
): ProgressionListMatch[] {
  const targets = list.positions.map(position => feature.references[position]?.target.key);
  if (!targets.length || targets.some(key => key === undefined)) return [];
  return inputs.groupsOf(owner).flatMap(group => {
    const families = familiesOf(group);
    const required = requiredKeys(group, inputs.keyOf, level);
    const covers = targets.every(key => {
      const target = planned.get(key!);
      if (!target) return required.has(key!);
      return target.kind === "optionalFeature" && target.families.some(family => families.includes(family));
    });
    const gained = gainedAt(group, level);
    if (!covers || (list.count === undefined ? gained <= 0 : gained !== list.count)) return [];
    return [{ owner: owner.key, feature: feature.key, list: list.key, group: groupName(group), level, count: list.count }];
  });
}

const audited = (match: ProgressionListMatch) => (match.count === undefined ? AUDITED_EXPANSIONS : AUDITED_DUPLICATES).has(auditKey(match));

/**
 * Removes each listed `options` choice that only repeats an optional-feature progression, and turns its links into
 * mentions so the feature no longer grants every listed option. A list is a duplicate when every class or subclass
 * that reaches its feature, in the plan or outside it, does so through its own progression at a level where one of
 * its optional-feature groups matches the list (`matchProgressionList`) and the audit confirms that owner, feature,
 * list, group and level. Anything else that reaches the feature (a feat, an option outside any progression, an owner
 * the plan leaves out without the progression), an unconfirmed or independent list, or a different count, level or
 * family keeps the list as it was.
 */
export function consolidateOptionalProgressions(inputs: ProgressionInputs): void {
  const { rows, listsOf } = inputs;
  const planned = new Map(rows.map(row => [row.key, row]));
  if (![...listsOf.keys()].some(key => planned.has(key))) return;
  const referrers = new Map<string, Array<{ row: PcCatalogImportRow; relation: string; level?: number }>>();
  for (const row of [...rows, ...inputs.outside()]) {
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
      const verified = featureReaches.every(reach => reach.owner !== undefined
        && matchProgressionList(reach.owner, reach.level, feature, list, planned, inputs).some(audited));
      if (!verified) continue;
      feature.content.choices = feature.content.choices.filter(choice => choice.key !== list.key);
      for (const position of list.positions) feature.references[position] = { relation: "mention", target: feature.references[position].target };
    }
  }
}

/**
 * A progression whose `required` option is granted outright (2014 Four Elements: Elemental Attunement at 3) must
 * not offer that option again as a free pick, at that level or any later one. A family filter cannot leave one
 * option out, so each of the group's free picks lists its planned options exactly, the required ones left out:
 * links that a choice offers and only a pick grants. The choice keeps its key, label, count and level, so it stays
 * the same owner's answer. With fewer planned options than a pick needs, the family choice is kept.
 */
export function excludeRequiredFromFreePicks(inputs: Pick<ProgressionInputs, "rows" | "groupsOf" | "keyOf">): void {
  const { rows } = inputs;
  const optionals = rows.filter(row => row.kind === "optionalFeature")
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  for (const owner of rows) {
    if (!OWNER_KINDS.has(owner.kind)) continue;
    inputs.groupsOf(owner).forEach((group, index) => {
      const required = requiredKeys(group, inputs.keyOf);
      if (!required.size) return;
      const families = familiesOf(group);
      const eligible = optionals.filter(row => !required.has(row.key) && row.families.some(family => families.includes(family)));
      const prefix = `optionalfeatureProgression-${index + 1}-`;
      let positions: number[] | undefined;
      owner.content.choices = owner.content.choices.map(choice => {
        if (choice.kind !== "optionalFeature" || !choice.key.startsWith(prefix) || eligible.length < choice.count) return choice;
        positions ??= eligible.map(row => owner.references.push({ relation: "feature", target: { kind: row.kind, key: row.key } }) - 1);
        return { kind: "catalog", key: choice.key, label: choice.label, count: choice.count, level: choice.level, positions: [...positions] };
      });
    });
  }
}
