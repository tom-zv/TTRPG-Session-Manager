import type { PcBuild, PcFeatureGrant } from "shared/DTO/pcSheets/types.js";

export type PlacementChange = { hidden?: boolean; level?: number | null };

function placementKey(build: PcBuild, grant: PcFeatureGrant): string {
  // Synthetic row IDs can be reused when a choice is replaced or stat-block rows are edited.
  return build.features.some(row => row.id === grant.id) ? grant.id : JSON.stringify([grant.id, grant.name]);
}

export function readerPlacement(build: PcBuild, grant: PcFeatureGrant) {
  const key = placementKey(build, grant);
  return build.featurePlacements?.find(entry => entry.key === key);
}

export function placeFeature(build: PcBuild, grant: PcFeatureGrant, change: PlacementChange): PcBuild {
  const key = placementKey(build, grant);
  const placement = { ...readerPlacement(build, grant), key };
  if (change.hidden !== undefined) placement.hidden = change.hidden;
  let features = build.features;
  if (change.level !== undefined) {
    if (build.features.some(row => row.id === grant.id)) {
      features = features.map(row => row.id === grant.id ? { ...row, acquiredAtLevel: change.level ?? undefined } : row);
    } else if (change.level === null) delete placement.level;
    else placement.level = change.level;
  }
  const placements = (build.featurePlacements ?? []).filter(row => row.key !== key);
  if (placement.hidden !== undefined || placement.level !== undefined) placements.push(placement);
  return { ...build, features, featurePlacements: placements.length ? placements : undefined };
}
