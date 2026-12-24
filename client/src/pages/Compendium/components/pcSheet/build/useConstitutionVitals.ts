import type { PcAcquireEntity, PcBuild, PcLevelRecord, PcSheet } from "shared/DTO/pcSheets/types.js";
import {
  pcCountedScore, pcDropsReplacingLineage, pcLostIncreaseIds, pcReleaseSavedIncreases, pcScoreDecrease, pcTakenIncreases,
} from "shared/domain/encounters/dnd5e/pcAcquire/savedIncreases.js";
import { pcOriginPackageIds } from "shared/domain/encounters/dnd5e/pcAcquire/originPackage.js";
import { pcConstitutionGain, pcConstitutionHitPoints, pcWithMovedOutsidePicks } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { isBound } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import type { AcquireAnswers, AcquirePreview } from "../features/acquireDraft.js";
import { holdsHiddenOrigin, previewVitals } from "./VitalsPreview.js";

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });

type Scores = PcAcquireEntity["abilityScores"];

/**
 * A build as its save holds it before the acquisitions, by the server's own functions (`savedIncreases.ts`): what the
 * acquire preview starts from. `counted`: the Constitution the maximum sent, or held, counts already. `unread`: something
 * the build drops could not be read, so the save may release more than this.
 */
export interface ReleasedBuild {
  build: PcBuild;
  scores: Scores;
  counted: number;
  loading: boolean;
  unread: boolean;
}

/** `build` as submitted, with the `scores` its other parts leave; `sent`: the scores the request itself carries, left out when it carries none. */
export function useReleasedIncreases(sheet: PcSheet, { build, scores, sent }: { build: PcBuild; scores?: Scores; sent?: Scores }): ReleasedBuild {
  const catalog = usePcCatalogAdapter();
  const held = sheet.entity.abilityScores;
  // As the server compares them: a feat a moved level gave another id is still the same one.
  const stored = pcWithMovedOutsidePicks(sheet.build, build);
  const ids = pcLostIncreaseIds(stored, build);
  const { options, loading } = (catalog?.useDetails ?? noDetails)(ids);
  const released = pcReleaseSavedIncreases(stored, { build, entity: { ...sheet.entity, abilityScores: scores ?? sent ?? held } }, options,
    pcScoreDecrease(stored, build, sent, held));
  return {
    build: released.build, scores: released.entity.abilityScores, counted: pcCountedScore(stored, released.build, "con", held.con, (sent ?? held).con, options),
    loading, unread: !loading && ids.some(id => !options.has(id)),
  };
}

/**
 * Whether `next`, the build after its acquisitions, lost something whose points this viewer cannot tell, or took an
 * increase of its species while what decides whether the species gives any cannot be read: the save settles both.
 */
export function useUnreadLoss(sheet: PcSheet, next: PcBuild): { loading: boolean; unread: boolean } {
  const catalog = usePcCatalogAdapter();
  const stored = pcWithMovedOutsidePicks(sheet.build, next);
  const lost = pcLostIncreaseIds(stored, next);
  const taken = pcTakenIncreases(stored, next);
  const deciding = taken.length > 0 ? pcOriginPackageIds(next) : [];
  const { options, loading } = (catalog?.useDetails ?? noDetails)([...new Set([...lost, ...deciding])]);
  const missing = (ids: readonly number[]) => ids.some(id => !options.has(id));
  const ofSpecies = !loading && taken.some(({ ref, catalogId }) => ref === "species" || options.get(catalogId)?.kind === "lineage");
  return { loading, unread: pcDropsReplacingLineage(stored, next) || (!loading && missing(lost))
    || (ofSpecies && (missing(deciding) || holdsHiddenOrigin(sheet, next))) };
}

/**
 * The vitals a save leaves: `preview`, its build and scores after the acquisitions over `released`, with the maximum moved
 * once for the Constitution between them. `hp`: the maximum the save sends (else the held one stands). `levels`: the level
 * records it sends when they differ from the preview's. The `hp` returned leaves out catalog bonuses. While an encounter
 * holds the hit points the maximum stays, and `gained`, what Constitution would have moved it by, is owed.
 */
export function useSavedVitals(
  sheet: PcSheet, released: Pick<ReleasedBuild, "counted" | "loading" | "unread">, preview: Pick<AcquirePreview, "build" | "entity">, answers: AcquireAnswers,
  { hp = sheet.entity.hp, levels }: { hp?: number; levels?: PcLevelRecord[] } = {},
) {
  const lost = useUnreadLoss(sheet, preview.build);
  const build = levels ? { ...preview.build, levels } : preview.build;
  const { con } = preview.entity.abilityScores;
  const gained = pcConstitutionGain(sheet.build, build, released.counted, con, sheet.inventory.items);
  const bound = isBound(sheet.context);
  const maximum = bound ? sheet.entity.hp : pcConstitutionHitPoints(hp, sheet.build, build, released.counted, con, sheet.inventory.items);
  const vitals = previewVitals(sheet, { ...preview, build }, answers, { base: maximum, unread: released.unread || lost.unread, gained });
  const changed = (bound ? gained !== 0 : maximum !== sheet.entity.hp) || vitals.uncertain;
  return { vitals, hp: maximum, gained, changed, loading: released.loading || lost.loading };
}

/** The vitals of a save without acquisitions, or with some that leave Constitution alone: `change` is the build as it leaves it. */
export function useConstitutionVitals(sheet: PcSheet, change: { build: PcBuild; scores?: Scores }, answers: AcquireAnswers) {
  const released = useReleasedIncreases(sheet, change);
  return useSavedVitals(sheet, released, { build: released.build, entity: { ...sheet.entity, abilityScores: released.scores } }, answers);
}
