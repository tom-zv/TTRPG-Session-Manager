import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcAcquireEntity, PcBuild, PcBuildOrigin, PcFeatureChoice, PcOrigin, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcSamePlacements, sameBackground } from "./background.js";
import { ABILITY_KEYS } from "../playerCharacter.js";
import { replacedMark } from "./lineage.js";
import { PC_REPLACED_MARK } from "./marks.js";
import { isPcIncreaseMark, pcHeldLineages, pcIsChosenTrait, pcOriginPackageIds, pcSpeciesGivesWay } from "./originPackage.js";
import { parsePcOriginRef, pcBuildOrigins, pcOriginAt, updateOwnerOrigin } from "./origins.js";
import { type AppliedIncrease, clampScore, pcAppliedIncreases, pcReleaseDroppedIncreases, pcReleaseIncreaseMarks, type PcScoreDecrease } from "./scores.js";

// ─── What a build save gives up ───────────────────────────────────────────────
// Before its acquisitions, a build save takes back the ability points of the owners it drops. The server runs these
// functions over the locked build and the screens run them over the build they submit, so both name one maximum HP.
// What an acquisition itself releases (a displaced pick) belongs to the acquisition, never to this step.

type Options = ReadonlyMap<number, PcCatalogOptionDetail>;
type Scores = PcAcquireEntity["abilityScores"];

const isIncreaseMark = (mark: string) => mark.startsWith("choice.") || mark.startsWith("fixed.");
/** The owners that can hold increases, without the features when `origins`. */
const holders = (build: PcBuild, origins = false) => pcBuildOrigins(build)
  .filter(({ ref }) => !["pool", "spellSource", ...(origins ? ["feature"] : [])].includes(parsePcOriginRef(ref).kind));
const answersOf = (build: PcBuild, ref: PcOriginRef) =>
  build.features.find(feature => `feature:${feature.id}` === ref)?.choices ?? (pcOriginAt(build, ref) as PcBuildOrigin | undefined)?.choices ?? [];

/** The options of the owners of `before` that `after` dropped, relinked, or holds with fewer marks or answers: what the functions below read. */
export function pcLostIncreaseIds(before: PcBuild, after: PcBuild): number[] {
  const rule = pcChangesOriginPackage(before, after) && [after.species, ...after.features.map(feature => feature.source)].some(origin => origin?.applied?.some(mark => isPcIncreaseMark(mark) || replacedPoints(mark)))
    ? pcOriginPackageIds(after) : [];
  return [...new Set([...rule, ...holders(before).flatMap(({ ref, origin }) => {
    if (origin.catalogId === undefined || !origin.applied?.some(isIncreaseMark)) return [];
    const now = pcOriginAt(after, ref);
    const answers = answersOf(after, ref);
    const kept = now?.catalogId === origin.catalogId && origin.applied.every(mark => !isIncreaseMark(mark) || now.applied?.includes(mark))
      && answersOf(before, ref).every(answer => answers.some(entry => entry.key === answer.key));
    return kept ? [] : [origin.catalogId];
  })])];
}

/** The species and the linked features with an increase in `after` they did not have applied in `before`. */
export function pcTakenIncreases(before: PcBuild, after: PcBuild): { ref: PcOriginRef; catalogId: number }[] {
  return holders(after).flatMap(({ ref, origin }) => {
    if (origin.catalogId === undefined || (ref !== "species" && !ref.startsWith("feature:"))) return [];
    const was = pcOriginAt(before, ref);
    const held = was?.catalogId === origin.catalogId ? was.applied : undefined;
    return origin.applied?.some(mark => isPcIncreaseMark(mark) && !held?.includes(mark)) ? [{ ref, catalogId: origin.catalogId }] : [];
  });
}

/** The species and its held lineages: the owners whose increases give way to the background's. */
const speciesHolders = (build: PcBuild, options: Options): { ref: PcOriginRef; origin: PcOrigin }[] => [
  ...build.species ? [{ ref: "species" as const, origin: build.species }] : [],
  ...pcHeldLineages(build, options).map(feature => ({ ref: `feature:${feature.id}` as const, origin: feature.source })),
];

/** Whether a save changes what decides the origin that gives the increases: the background, the species, or the increases placed for the background. */
export function pcChangesOriginPackage(before: PcBuild, after: PcBuild): boolean {
  return (before.background !== after.background && !sameBackground(before.background, after.background))
    || before.species?.catalogId !== after.species?.catalogId || !pcSamePlacements(before.background?.custom?.abilities, after.background?.custom?.abilities);
}

/**
 * The increases of the species and its lineages that `after`, a save of `before`, gives back because the background gives
 * or asks for them now. A save that changes neither origin gives none back, whatever both applied before.
 */
export function pcSupersededIncreases(before: PcBuild, after: PcBuild, options: Options): { ref: PcOriginRef; origin: PcOrigin; increases: AppliedIncrease[] }[] {
  if (!pcChangesOriginPackage(before, after) || !pcSpeciesGivesWay(after, options)) return [];
  return speciesHolders(after, options).flatMap(({ ref, origin }) => {
    const option = origin.catalogId === undefined ? undefined : options.get(origin.catalogId);
    const increases = option ? pcAppliedIncreases(origin, answersOf(after, ref), option) : [];
    return increases.length ? [{ ref, origin, increases }] : [];
  });
}

/**
 * `state` less the increases `pcSupersededIncreases` names, each once. Their answers go with them, so an older background
 * asks again, and an increase a lineage replaced no longer comes back with it.
 */
function releaseSuperseded(previous: PcBuild, state: { build: PcBuild; entity: PcAcquireEntity }, options: Options, decrease: PcScoreDecrease) {
  if (!pcChangesOriginPackage(previous, state.build) || !pcSpeciesGivesWay(state.build, options)) return state;
  const released = pcSupersededIncreases(previous, state.build, options).reduce((current, { ref, origin, increases }) => {
    const { build, entity } = pcReleaseIncreaseMarks(current, ref, origin, options.get(origin.catalogId!)!, answersOf(current.build, ref), decrease);
    const asked = ({ key }: PcFeatureChoice) => !increases.some(({ mark }) => mark.startsWith(`choice.${key}.`));
    const species = ref === "species" ? build.species : undefined;
    return { entity, build: species ? { ...build, species: { ...species, ...(species.choices ? { choices: species.choices.filter(asked) } : {}) } }
      : { ...build, features: build.features.map(feature => `feature:${feature.id}` === ref ? { ...feature, choices: feature.choices.filter(asked) } : feature) } };
  }, state);
  if (!released.build.species?.applied?.some(replacedPoints)) return released;
  return { ...released, build: updateOwnerOrigin(released.build, "species", species =>
    ({ ...species, applied: species.applied?.map(mark => replacedPoints(mark) ? mark.slice(0, mark.lastIndexOf("=")) : mark) })) };
}

const replacedPoints = (mark: string) => replacedMark(mark)?.points !== undefined;

/** Whether `after` drops a pick of a species whose lineage replaces increases: the save gives those back by the lineage's own entry. */
export const pcDropsReplacingLineage = (before: PcBuild, after: PcBuild): boolean =>
  before.species?.applied?.some(mark => mark.startsWith(PC_REPLACED_MARK)) === true && after.species?.catalogId === before.species.catalogId
  && before.features.some(feature => pcIsChosenTrait(before, feature) && !after.features.some(entry => entry.id === feature.id));

/** The points of `ability` one owner of `before` no longer gives in `after`, below 0 for a penalty it gave. */
function lostBy(ref: PcOriginRef, before: PcBuild, after: PcBuild, ability: PcAbility, options: Options): number {
  const catalogId = pcOriginAt(before, ref)?.catalogId;
  const given = (build: PcBuild) => {
    const origin = pcOriginAt(build, ref);
    if (!origin || origin.catalogId !== catalogId) return 0;
    const option = catalogId === undefined ? undefined : options.get(catalogId);
    return [...ref === "background" ? origin.custom?.abilities ?? [] : [], ...option ? pcAppliedIncreases(origin, answersOf(build, ref), option) : []]
      .reduce((sum, entry) => entry.ability === ability ? sum + entry.amount : sum, 0);
  };
  const was = given(before);
  // Another typed background links no entry either: its increases are new, not what the first one keeps.
  const now = ref === "background" && !sameBackground(before.background, after.background) ? 0 : given(after);
  return was < 0 ? Math.min(0, was - now) : Math.max(0, was - now);
}

/**
 * How far a save lowers each score below the held one (`held − sent`), below 0 for a raise, for the releases to consume.
 * Empty when it sends no scores, and for scores sent with other base scores: those were typed and pay for no release.
 */
export function pcScoreDecrease(stored: PcBuild | null, requested: PcBuild, sent: Scores | undefined, held: Scores): PcScoreDecrease {
  if (!sent || !sameBase(stored, requested)) return new Map();
  return new Map(ABILITY_KEYS.map(ability => [ability, held[ability] - sent[ability]] as const));
}

const sameBase = (stored: PcBuild | null, requested: PcBuild) => {
  const [was, now] = [stored?.originScores, requested.originScores];
  return was?.method === now?.method && (Object.keys(now?.base ?? was?.base ?? {}) as PcAbility[]).every(ability => was?.base[ability] === now?.base[ability]);
};

/** What a sender could not read, and the scores it typed itself: those stay as typed. */
export interface UnseenOrigins { isUnseen: (catalogId: number) => boolean; typed: ReadonlySet<PcAbility> }

/** The abilities whose score a save typed: raised over the held one, or sent with other base scores. */
export function pcTypedScores(stored: PcBuild | null, requested: PcBuild, sent: Scores | undefined, held: Scores): Set<PcAbility> {
  const typed = sent && !sameBase(stored, requested);
  return new Set(ABILITY_KEYS.filter(ability => sent && (typed || sent[ability] > held[ability])));
}

/**
 * `state`, a save of `previous`, less the points of the features and feature answers it dropped. `decrease` (consumed here)
 * is first spent on the class, species and background increases (and penalties) the save gives up, which only the request settles in the
 * scores: one point of it never pays for two owners. `unseen`: the options the sender could not read, so its scores still hold what an origin
 * linked to one gave. Such a species or background, when dropped, gives back here what the request did not take. Then the species' increases go that a changed origin leaves to the background. The same background's own parts are settled with it (`applyPcBackgroundCustom`).
 */
export function pcReleaseSavedIncreases(
  previous: PcBuild, state: { build: PcBuild; entity: PcAcquireEntity }, options: Options, decrease: PcScoreDecrease = new Map(), unseen?: UnseenOrigins,
): { build: PcBuild; entity: PcAcquireEntity } {
  const abilityScores = { ...state.entity.abilityScores };
  for (const { ref, origin } of holders(previous, true)) {
    if (ref === "background" && sameBackground(previous.background, state.build.background)) continue;
    const hidden = (ref === "species" || ref === "background") && origin.catalogId !== undefined && unseen?.isUnseen(origin.catalogId)
      && pcOriginAt(state.build, ref)?.catalogId !== origin.catalogId;
    for (const ability of hidden ? ABILITY_KEYS : [...decrease.keys()]) {
      const lost = lostBy(ref, previous, state.build, ability, options);
      const budget = decrease.get(ability);
      // An origin the sender read is settled in its scores whole, also where a raise hides a lowering. Of a hidden one only what it lowered.
      const taken = hidden ? Math.min(Math.max(0, budget ?? 0), Math.max(0, lost)) : lost;
      if (taken && budget !== undefined) decrease.set(ability, budget - taken);
      if (!hidden || unseen!.typed.has(ability)) continue;
      const score = abilityScores[ability];
      abilityScores[ability] = clampScore(Math.max(Math.min(state.build.originScores?.base[ability] ?? 1, score), score - (lost - taken)));
    }
  }
  if (unseen) state = { ...state, entity: { ...state.entity, abilityScores } };
  return releaseSuperseded(previous, pcReleaseDroppedIncreases(previous, state, options, decrease), options, decrease);
}

/**
 * The score a save's maximum HP already counts: the held one, moved only by what the request typed. Sent with other base
 * scores, it was typed. Otherwise it is a change plan's as far as `released`, the build before its acquisitions, lost
 * increases (or penalties), and typed beyond that. From here to the final score is what increases taken or given up changed.
 */
export function pcCountedScore(stored: PcBuild | null, released: PcBuild, ability: PcAbility, held: number, sent: number, options: Options): number {
  if (sent === held || !stored || !sameBase(stored, released)) return sent;
  const lost = holders(stored).reduce((sum, { ref }) => sum + lostBy(ref, stored, released, ability, options), 0);
  return sent < held ? sent + Math.min(held - sent, Math.max(0, lost)) : sent - Math.min(sent - held, Math.max(0, -lost));
}
