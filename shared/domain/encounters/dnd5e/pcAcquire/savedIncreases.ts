import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcAcquireEntity, PcBuild, PcBuildOrigin, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { sameBackground } from "./background.js";
import { PC_REPLACED_MARK } from "./marks.js";
import { parsePcOriginRef, pcBuildOrigins, pcOriginAt } from "./origins.js";
import { pcAppliedIncreases, pcReleaseDroppedIncreases, type PcScoreDecrease } from "./scores.js";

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
  return [...new Set(holders(before).flatMap(({ ref, origin }) => {
    if (origin.catalogId === undefined || !origin.applied?.some(isIncreaseMark)) return [];
    const now = pcOriginAt(after, ref);
    const answers = answersOf(after, ref);
    const kept = now?.catalogId === origin.catalogId && origin.applied.every(mark => !isIncreaseMark(mark) || now.applied?.includes(mark))
      && answersOf(before, ref).every(answer => answers.some(entry => entry.key === answer.key));
    return kept ? [] : [origin.catalogId];
  }))];
}

/** Whether `after` drops a pick of a species whose lineage replaces increases: the save gives those back by the lineage's own entry. */
export const pcDropsReplacingLineage = (before: PcBuild, after: PcBuild): boolean =>
  before.species?.applied?.some(mark => mark.startsWith(PC_REPLACED_MARK)) === true && after.species?.catalogId === before.species.catalogId
  && before.features.some(feature => feature.from && !after.features.some(entry => entry.id === feature.id));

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
 * How far a save lowers each score below the held one (`held − sent`), for the releases to consume. Scores sent with other
 * base scores were typed: their decrease pays for no release.
 */
export function pcScoreDecrease(stored: PcBuild | null, requested: PcBuild, sent: Scores | undefined, held: Scores): PcScoreDecrease {
  if (!sent || !sameBase(stored, requested)) return new Map();
  return new Map((Object.keys(held) as PcAbility[]).flatMap(ability => sent[ability] < held[ability] ? [[ability, held[ability] - sent[ability]] as const] : []));
}

const sameBase = (stored: PcBuild | null, requested: PcBuild) => {
  const [was, now] = [stored?.originScores, requested.originScores];
  return was?.method === now?.method && (Object.keys(now?.base ?? was?.base ?? {}) as PcAbility[]).every(ability => was?.base[ability] === now?.base[ability]);
};

/**
 * `state`, a save of `previous`, less the points of the features and feature answers it dropped. `decrease` (consumed here)
 * is first spent on the class, species and background increases the save gives up, which only the request takes off the scores: one point
 * of it never pays for two owners. The same background's own parts are settled with it (`applyPcBackgroundCustom`).
 */
export function pcReleaseSavedIncreases(
  previous: PcBuild, state: { build: PcBuild; entity: PcAcquireEntity }, options: Options, decrease: PcScoreDecrease = new Map(),
): { build: PcBuild; entity: PcAcquireEntity } {
  for (const { ref } of holders(previous, true)) {
    if (ref === "background" && sameBackground(previous.background, state.build.background)) continue;
    for (const [ability, amount] of decrease) decrease.set(ability, Math.max(0, amount - Math.max(0, lostBy(ref, previous, state.build, ability, options))));
  }
  return pcReleaseDroppedIncreases(previous, state, options, decrease);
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
