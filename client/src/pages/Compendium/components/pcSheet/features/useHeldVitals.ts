import { useMemo } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireRequest, PcBuildSave, PcFeature, PcFeatureChoice, PcSheet } from "shared/DTO/pcSheets/types.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { clampScore, pcAbilityAward, pcReleaseAbilityAnswers, pcReleaseDroppedIncreases } from "shared/domain/encounters/dnd5e/pcAcquire/scores.js";
import { pcConstitutionGain, pcConstitutionHitPoints, pcLostFeaturePicks } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { previewVitals } from "../build/VitalsPreview.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { NO_ANSWERS } from "./acquireDraft.js";
import { replaceFeature } from "./buildChanges.js";
import type { HeldChoices } from "./useHeldChoices.js";

/** The scores after a feature's changed answers: what the save releases of the old ones, then what it takes for the new. */
function answeredScores(sheet: PcSheet, feature: PcFeature, option: PcCatalogOptionDetail, choices: PcFeatureChoice[], requests: PcAcquireRequest[]) {
  const ref = `feature:${feature.id}` as const;
  const build = replaceFeature(sheet.build, feature.id, current => ({ ...current, choices }));
  let state = pcReleaseDroppedIncreases(sheet.build, { build, entity: sheet.entity }, new Map([[option.id, option]]));
  const own = requests.filter(request => request.optionId === option.id && request.featureId === feature.id);
  if (own.length > 0) {
    const replaced = feature.choices.filter(old => pcAbilityAward(option, old.key)
      && choices.some(answer => answer.key === old.key && JSON.stringify(answer) !== JSON.stringify(old)));
    state = pcReleaseAbilityAnswers(state, ref, feature.source, option, replaced);
  }
  const keys = new Set(own.flatMap(request => request.keys));
  const { lines } = resolveAcquirePlan(option, {
    build: state.build, entity: state.entity, characterLevel: Math.max(1, pcTotalLevel(build)), classId: feature.classId, featureId: feature.id, selections: choices,
  });
  const abilityScores = { ...state.entity.abilityScores };
  for (const { key, apply, alreadyPresent } of lines) {
    if (keys.has(key) && !alreadyPresent && apply?.kind === "abilityIncrease") abilityScores[apply.ability] = clampScore(abilityScores[apply.ability] + apply.amount);
  }
  return { build: state.build, entity: { ...sheet.entity, ...state.entity, abilityScores } };
}

/**
 * The maximum HP a feature's changed answers leave, for the two editors to show before saving. Undefined while it stays, and in an encounter while nothing more is owed.
 * The number is confirmed only when the answers change scores and saves alone: another grant can bring hit points of its own.
 */
export function useHeldVitals(feature: PcFeature, option: PcCatalogOptionDetail | undefined, held: HeldChoices, canAuthor?: boolean) {
  const { sheet } = usePcSheetAdapter();
  const { dirty, blocked, commit } = held;
  const result = option && dirty && !blocked ? commit(canAuthor) : undefined;
  const key = JSON.stringify(result);
  return useMemo(() => {
    if (!option || !result || Object.keys(result.errors).length > 0) return undefined;
    const next = answeredScores(sheet, feature, option, result.choices, result.requests);
    const change = [sheet.build, next.build, sheet.entity.abilityScores.con, next.entity.abilityScores.con, sheet.inventory.items] as const;
    const hp = pcConstitutionHitPoints(sheet.entity.hp, ...change);
    const gained = pcConstitutionGain(...change);
    if (isBound(sheet.context) ? gained === 0 : hp === sheet.entity.hp) return undefined;
    const vitals = previewVitals(sheet, next, NO_ANSWERS, { base: hp, gained });
    // A feature held for an answer that goes can give points back, which only the save reads.
    const scoresOnly = pcLostFeaturePicks(sheet.build, next.build).length === 0 && result.requests.every(request => request.keys.every(line => /^\d+:(abilityIncrease|save):/.test(line)));
    return { vitals, confirm: scoresOnly ? (change: PcBuildSave) => vitals.confirm(change) : undefined };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `result`
  }, [sheet, feature, option, key]);
}
