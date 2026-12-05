import { isOutsideFeature } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import type { PcBuild, PcFeature } from "shared/DTO/pcSheets/types.js";

export type PlacementChange = { hidden?: boolean; level?: number | null };

function placementKey(build: PcBuild, feature: PcFeature): string {
  // Synthetic row IDs can be reused when a choice is replaced or stat-block rows are edited.
  return build.features.some(row => row.id === feature.id) ? feature.id : JSON.stringify([feature.id, feature.name]);
}

export function readerPlacement(build: PcBuild, feature: PcFeature) {
  const key = placementKey(build, feature);
  return build.featurePlacements?.find(entry => entry.key === key);
}

export const hasAward = (feature: PcFeature) => Boolean(feature.classId || feature.from || isOutsideFeature(feature));

export function placeFeature(build: PcBuild, feature: PcFeature, change: PlacementChange): PcBuild {
  const key = placementKey(build, feature);
  const placement = { ...readerPlacement(build, feature), key };
  if (change.hidden !== undefined) placement.hidden = change.hidden;
  let features = build.features;
  if (change.level !== undefined) {
    if (!hasAward(feature) && build.features.some(row => row.id === feature.id)) {
      features = features.map(row => row.id === feature.id ? { ...row, acquiredAtLevel: change.level ?? undefined } : row);
    } else if (change.level === null) delete placement.level;
    else placement.level = change.level;
  }
  const placements = (build.featurePlacements ?? []).filter(row => row.key !== key);
  if (placement.hidden !== undefined || placement.level !== undefined) placements.push(placement);
  return { ...build, features, featurePlacements: placements.length ? placements : undefined };
}
