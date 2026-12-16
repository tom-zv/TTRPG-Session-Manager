import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeatureChoice, PcOrigin, PcOriginRef } from "shared/DTO/pcSheets/types.js";

// ─── Weapon Mastery (catalog-effects-gaps 06, design §5) ──────────────────────
// A mastery choice is a finite proficiency choice with `mastery: true` on a class, subclass or feat. Its values are
// weapon kinds keyed `weapon:<pcTrainingKey(name)>`, whether the importer wrote them or the GM typed them, so one kind is
// one pick everywhere. A pick grants no training: it is a saved answer only, on the class or subclass origin by its
// award key, or on the held feat's feature like its other answers. A character holds each kind's mastery once, across
// its awards, classes and feats. A class's printed limit on which kinds it may pick stays in its text and is not checked.

export type PcMasteryChoice = Extract<PcCatalogChoice, { mastery?: true }> & { kind: "proficiency"; mastery: true };

export const isPcMasteryChoice = (choice: PcCatalogChoice | undefined): choice is PcMasteryChoice =>
  choice?.kind === "proficiency" && choice.mastery === true;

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
 * The first new mastery pick the build may not hold (design §5): a kind its award does not offer, an award its owner has
 * not reached, or a kind another mastery pick of the character already holds, within the answer, across the owner's
 * awards, or on another class or feat. A pick `stored` holds at the same owner, option, award and kind is judged
 * already and stays, so an unchanged save never fails on it; of two new picks of one kind the later one is refused.
 * `only` limits the owners whose new picks are judged (all others still count as taken).
 */
export function pcMasteryIssue(
  build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>, stored?: PcBuild | null, only?: (ref: PcOriginRef) => boolean,
): PcMasteryIssue | undefined {
  const before = stored ? owners(stored) : [];
  const held = (owner: Owner, key: string, value: string) => before.some(old => old.ref === owner.ref && old.origin.catalogId === owner.origin.catalogId
    && old.answers.some(answer => answer.key === key && answer.selections.some(pick => pick.key === value)));
  const picks = owners(build).flatMap(owner => ownerPicks(owner, options).map(pick => ({ ...pick, held: held(owner, pick.key, pick.value) })));
  // Kept picks claim their kinds first, so a new pick is the one refused even when it comes earlier in the build.
  const taken = new Set(picks.filter(pick => pick.held).map(pick => pick.value));
  for (const pick of picks) {
    if (pick.held) continue;
    const judged = !only || only(pick.ref);
    if (judged && !pick.choice.values.some(value => value.value === pick.value)) {
      return { ref: pick.ref, key: pick.key, at: pick.at, message: "Not one of this choice's values." };
    }
    if (judged && !pcMasteryAwardReached(pick.choice, pick.level)) {
      return { ref: pick.ref, key: pick.key, at: pick.at, message: "The character has not reached this award." };
    }
    if (judged && taken.has(pick.value)) {
      return { ref: pick.ref, key: pick.key, at: pick.at, message: "The character already has this weapon's mastery: choose another." };
    }
    taken.add(pick.value);
  }
  return undefined;
}
