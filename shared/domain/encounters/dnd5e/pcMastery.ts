import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { WeaponMasteryPick } from "shared/DTO/pcSheets/ranger.js";
import type { PcBuild, PcFeature, PcFeatureChoice, PcOrigin, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcTrainingKey } from "./pcTraining.js";

// ─── Weapon Mastery (catalog-effects-gaps 06, design §5) ──────────────────────
// A mastery choice is a finite proficiency choice with `mastery: true` on a class, subclass or feat. Its values are
// weapon kinds keyed `weapon:<pcTrainingKey(name)>`, whether the importer wrote them or the GM typed them, so one kind is
// one pick everywhere. A pick grants no training: it is a saved answer only, on the class or subclass origin by its
// award key, or on the held feat's feature like its other answers. A character holds each kind's mastery once, across
// its awards, classes and feats. A class's printed limit on which kinds it may pick stays in its text and is not checked.

export type PcMasteryChoice = Extract<PcCatalogChoice, { mastery?: true }> & { kind: "proficiency"; mastery: true };

export const isPcMasteryChoice = (choice: PcCatalogChoice | undefined): choice is PcMasteryChoice =>
  choice?.kind === "proficiency" && choice.mastery === true;

/**
 * The server's own record that an owner's answer `<key>` is a weapon mastery award: `mastery.<key>` on the owner's origin
 * (a feature's source). Only the server writes it (`pcWithMasteryMarks`), so a refresh that drops the answer after the
 * catalog removed its choice still knows its `weapon:` picks gave no training (06-R1).
 */
export const PC_MASTERY_MARK = "mastery.";
export const pcMasteryMark = (key: string): string => `${PC_MASTERY_MARK}${key}`;
/** Whether the owner's answer `key` is marked as a mastery award. */
export const isPcMasteryAnswer = (origin: PcOrigin | undefined, key: string): boolean => origin?.applied?.includes(pcMasteryMark(key)) ?? false;

/** The value of a weapon kind among the mastery picks. The books call one kind by three names. */
export const pcMasteryKey = (kind: string) => `weapon:${pcTrainingKey(/^(wooden )?staff$/i.test(kind.trim()) ? "Quarterstaff" : kind)}`;

/** One held mastery pick: its owner, award key, position in the answer and weapon-kind value. */
export interface PcMasteryPick {
  ref: PcOriginRef;
  key: string;
  /** The pick's index in its answer's selections. */
  at: number;
  value: string;
  label: string;
}

interface Owner { ref: PcOriginRef; origin: PcOrigin; answers: readonly PcFeatureChoice[]; level: number }

/** The catalog kind whose mastery awards an owner may hold: a class's on its class, a subclass's on it, a feat's on its feature (design §5, 06-R4). */
const ownerKind = (ref: PcOriginRef) => ref.startsWith("class:") ? "class" : ref.startsWith("subclass:") ? "subclass" : "feat";

/** The owners that can hold a mastery answer, each with the level its awards are judged at: a class's or subclass's class level, else the character's. */
function owners(build: PcBuild): Owner[] {
  const total = build.classes.reduce((sum, entry) => sum + entry.level, 0);
  return [
    ...build.classes.flatMap(entry => [
      { ref: `class:${entry.id}` as const, origin: entry.origin, answers: entry.origin.choices ?? [], level: entry.level },
      ...(entry.subclass ? [{ ref: `subclass:${entry.id}` as const, origin: entry.subclass, answers: entry.subclass.choices ?? [], level: entry.level }] : []),
    ]),
    ...build.features.map(feature => ({ ref: `feature:${feature.id}` as const, origin: feature.source, answers: feature.choices, level: total })),
  ];
}

/** Every mastery answer marked on the build, read without the catalog. */
export function pcHeldMasteries(build: PcBuild): WeaponMasteryPick[] {
  return owners(build).flatMap(({ ref, origin, answers }) => answers.filter(answer => isPcMasteryAnswer(origin, answer.key))
    .flatMap(({ key, selections }) => selections.map(pick => ({ ref, key, weapon: pick.key, label: pick.label }))));
}

/** Whether the build still has the owner an award belongs to, answered or not. */
export const pcHoldsOwner = (build: PcBuild, ref: PcOriginRef) => owners(build).some(owner => owner.ref === ref);

/** The catalog IDs of the owners whose answers could be mastery picks: what `pcMasteryPicks` and `pcMasteryIssue` read. */
export function pcMasteryOwnerIds(build: PcBuild): number[] {
  return [...new Set(owners(build).flatMap(({ origin, answers }) =>
    origin.catalogId !== undefined && answers.some(answer => answer.selections.length > 0) ? [origin.catalogId] : []))];
}

function ownerPicks(owner: Owner, options: ReadonlyMap<number, PcCatalogOptionDetail>): (PcMasteryPick & { choice: PcMasteryChoice; level: number })[] {
  const option = owner.origin.catalogId === undefined ? undefined : options.get(owner.origin.catalogId);
  if (!option) return [];
  return owner.answers.flatMap(answer => {
    const choice = option.choices.find(entry => entry.key === answer.key);
    if (!isPcMasteryChoice(choice)) return [];
    return answer.selections.map((pick, at) => ({ ref: owner.ref, key: answer.key, at, value: pick.key, label: pick.label, choice, level: owner.level }));
  });
}

/**
 * Every mastery pick the build holds, in build order (classes with their subclasses, then features), as the owners'
 * options read now (`options`, by catalog ID). An owner whose option is not given counts nothing.
 */
export function pcMasteryPicks(build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): PcMasteryPick[] {
  return owners(build).flatMap(owner => ownerPicks(owner, options).map(({ ref, key, at, value, label }) => ({ ref, key, at, value, label })));
}

/** The weapon kinds the build's other mastery picks hold, for a chooser of `ref`'s award `key`: one taken elsewhere is not offered again. */
export function pcMasteryTaken(build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>, ref: PcOriginRef, key: string): Set<string> {
  return new Set(pcMasteryPicks(build, options).filter(pick => pick.ref !== ref || pick.key !== key).map(pick => pick.value));
}

/** Whether an owner at `level` has reached a mastery award: a class's or subclass's by its class level, a feat's by the character's. */
export const pcMasteryAwardReached = (choice: Pick<PcMasteryChoice, "level">, level: number): boolean =>
  choice.level === undefined || choice.level <= level;

export interface PcMasteryIssue {
  ref: PcOriginRef;
  key: string;
  at: number;
  message: string;
}

/**
 * The first new mastery pick the build may not hold (design §5): one its owner may not hold (a class's or subclass's award
 * answered on a feature, 06-R4), a kind its award does not offer, an award its owner has not reached, or a kind another
 * mastery pick of the character already holds, within the answer, across the owner's awards, or on another class or feat.
 * A pick `stored` holds at the same owner, option, award and kind is held: it claims its kind first and is never refused,
 * so an unchanged save never fails on it. One of an award above a level its owner lost since is not held but new: the
 * pick went with the level, and sending it back is judged and refused (06-R3). `only` limits the owners whose new picks are judged; the new picks of the others
 * (an earlier acquisition of the save) claim their kinds before any judged one, whatever the order of the build (06-R2).
 * Of two judged picks of one kind the later one is refused.
 */
export function pcMasteryIssue(
  build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>, stored?: PcBuild | null, only?: (ref: PcOriginRef) => boolean,
): PcMasteryIssue | undefined {
  const before = stored ? owners(stored) : [];
  // Held through this save: stored, and not an award above a level the owner lost since (a lowered class's, or a feat's
  // after an Undo), which a request sends back as a new pick.
  const held = (owner: Owner, pick: { key: string; value: string; choice: PcMasteryChoice }) => before.some(old => old.ref === owner.ref
    && old.origin.catalogId === owner.origin.catalogId && (old.level <= owner.level || pcMasteryAwardReached(pick.choice, owner.level))
    && old.answers.some(answer => answer.key === pick.key && answer.selections.some(entry => entry.key === pick.value)));
  const picks = owners(build).flatMap(owner => ownerPicks(owner, options).map(pick => ({
    ...pick, kind: options.get(owner.origin.catalogId!)!.kind, held: held(owner, pick), judged: !only || only(owner.ref),
  })));
  const issue = (pick: PcMasteryPick, message: string): PcMasteryIssue => ({ ref: pick.ref, key: pick.key, at: pick.at, message });
  const rank = (pick: { held: boolean; judged: boolean }) => pick.held ? 0 : pick.judged ? 2 : 1;
  const taken = new Set<string>();
  for (const pick of [...picks].sort((a, b) => rank(a) - rank(b))) {
    if (pick.judged && !pick.held && pick.kind !== ownerKind(pick.ref)) return issue(pick, "This award is not this owner's to give.");
    if (pick.judged && !pick.held && !pick.choice.values.some(value => value.value === pick.value)) return issue(pick, "Not one of this choice's values.");
    if (pick.judged && !pick.held && !pcMasteryAwardReached(pick.choice, pick.level)) return issue(pick, "The character has not reached this award.");
    if (pick.judged && !pick.held && taken.has(pick.value)) return issue(pick, "The character already has this weapon's mastery: choose another.");
    taken.add(pick.value);
  }
  return undefined;
}

/**
 * An owner's answers without the mastery picks of awards above `level` (a class's or subclass's class level, a feat's
 * character level): what a lowered level loses (06-R5, R6), with their marks. `held`, when given, limits the picks that
 * go to the ones it stores, so a pick sent anew is judged rather than dropped. Every other answer and mark stays.
 */
export function pcMasteryThroughLevel<T extends PcOrigin>(
  origin: T, answers: readonly PcFeatureChoice[], option: PcCatalogOptionDetail | null | undefined, level: number, held?: readonly PcFeatureChoice[],
): { origin: T; answers: PcFeatureChoice[] } {
  const above = (key: string) => {
    const choice = option?.choices.find(entry => entry.key === key);
    return isPcMasteryChoice(choice) && !pcMasteryAwardReached(choice, level);
  };
  if (!answers.some(answer => above(answer.key))) return { origin, answers: [...answers] };
  const kept = answers.flatMap(answer => {
    if (!above(answer.key)) return [answer];
    const stored = held?.find(entry => entry.key === answer.key);
    const selections = held ? answer.selections.filter(pick => !stored?.selections.some(old => old.key === pick.key)) : [];
    return selections.length > 0 ? [{ ...answer, selections }] : [];
  });
  const gone = answers.filter(answer => !kept.some(entry => entry.key === answer.key)).map(answer => pcMasteryMark(answer.key));
  const applied = origin.applied?.filter(mark => !gone.includes(mark));
  const next: T = { ...origin, ...(applied ? { applied } : {}) };
  if (next.applied?.length === 0) delete next.applied;
  return { origin: next, answers: kept };
}

/** A held feature without the mastery picks of its awards above character level `level` (`pcMasteryThroughLevel`). */
export function pcFeatureMasteryThroughLevel(feature: PcFeature, option: PcCatalogOptionDetail | null | undefined, level: number, held?: readonly PcFeatureChoice[]): PcFeature {
  const { origin, answers } = pcMasteryThroughLevel(feature.source, feature.choices, option, level, held);
  return origin === feature.source ? feature : { ...feature, source: origin, choices: answers };
}

/**
 * The build with a `mastery.<key>` mark on each owner for each answer its option's mastery award holds now
 * (`options`, by catalog ID), and without the marks of answers it no longer holds. A mark of an answer whose option or
 * choice cannot be read stays: it is that answer's only evidence (06-R1).
 */
export function pcWithMasteryMarks(build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): PcBuild {
  const marked = <T extends PcOrigin>(origin: T, answers: readonly PcFeatureChoice[]): T => {
    const option = origin.catalogId === undefined ? undefined : options.get(origin.catalogId);
    const answered = (key: string) => answers.some(answer => answer.key === key && answer.selections.length > 0);
    const mastery = (key: string) => isPcMasteryChoice(option?.choices.find(choice => choice.key === key));
    const before = origin.applied ?? [];
    const known = (key: string) => option?.choices.some(choice => choice.key === key) ?? false;
    const kept = before.filter(mark => {
      if (!mark.startsWith(PC_MASTERY_MARK)) return true;
      const key = mark.slice(PC_MASTERY_MARK.length);
      return answered(key) && (!known(key) || mastery(key));
    });
    const added = answers.filter(answer => answer.selections.length > 0 && mastery(answer.key)).map(answer => pcMasteryMark(answer.key));
    const applied = [...new Set([...kept, ...added])];
    if (applied.length === before.length && applied.every((mark, at) => mark === before[at])) return origin;
    const next: T = { ...origin, applied };
    if (applied.length === 0) delete next.applied;
    return next;
  };
  const classes = build.classes.map(entry => {
    const origin = marked(entry.origin, entry.origin.choices ?? []);
    const subclass = entry.subclass && marked(entry.subclass, entry.subclass.choices ?? []);
    return origin === entry.origin && subclass === entry.subclass ? entry : { ...entry, origin, ...(subclass ? { subclass } : {}) };
  });
  const features = build.features.map(feature => {
    const source = marked(feature.source, feature.choices);
    return source === feature.source ? feature : { ...feature, source };
  });
  return classes.every((entry, at) => entry === build.classes[at]) && features.every((feature, at) => feature === build.features[at])
    ? build : { ...build, classes, features };
}
