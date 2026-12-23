import type { PcBuild, PcFeature, PcFeatureId, PcManualPoolId, PcPoolDefinition, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcCostPools } from "shared/domain/encounters/dnd5e/pcAcquire/pools.js";
import { pcAwaitsAbility } from "shared/domain/encounters/dnd5e/pcPoolRules.js";
import { pcSpellResourcePool } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import type { ResourceScaling } from "./ResourceConfigFields.js";
import { scalingText } from "./rulesText.js";
import { newLocalId, poolFromConfig, reconfigurePool, replaceFeature, type ResourceConfig } from "./buildChanges.js";

/** The feature's own pools. Generated ones (slots, Hit Dice) are configured by the class. */
export const featureManualPools = (build: PcBuild, feature: PcFeature): PcPoolDefinition[] =>
  (feature.poolIds ?? []).flatMap(id => build.pools.filter(pool => pool.id === id));

/** A scaled pool's rule and current maximum, for Configure uses: as calculated, with what later options change on it. */
export function poolScaling(sheet: PcSheet, poolId: PcManualPoolId | undefined): ResourceScaling | undefined {
  const pool = sheet.build.pools.find(entry => entry.id === poolId);
  if (!pool?.scaling) return undefined;
  const view = sheet.calculated.pools.find(entry => entry.id === pool.id);
  const scaling = view?.scaling ?? pool.scaling;
  return {
    text: scalingText(scaling, sheet.build.classes), capacity: view?.capacity ?? 0,
    ...(view?.unlimited ? { unlimited: true as const } : {}), ...(pcAwaitsAbility(scaling) ? { waiting: true as const } : {}),
  };
}

/** Names of the other features and spells that spend this pool. */
export const poolSharers = (build: PcBuild, poolId: PcManualPoolId, featureId: PcFeatureId): string[] => [
  ...build.features.filter(entry => entry.id !== featureId && entry.poolIds?.includes(poolId)).map(entry => entry.name),
  ...build.spellSources.flatMap(source => source.spells.filter(spell => spell.freeUsePoolId === poolId
    || (spell.binding?.kind === "resource" && pcSpellResourcePool(build, spell.binding)?.id === poolId)).map(spell => spell.name)),
];

/**
 * One pool's saved uses: reconfigured from the form's `opening` values, newly tracked (no `poolId`), or
 * no longer tracked by this feature (no `config`). Only a feature's own unshared pool goes with the link.
 */
export function applyUses(build: PcBuild, featureId: PcFeatureId, poolId: PcManualPoolId | undefined, config?: ResourceConfig, opening?: ResourceConfig): PcBuild {
  if (poolId && config) {
    return { ...build, pools: build.pools.map(entry => (entry.id === poolId ? reconfigurePool(entry, config, opening) : entry)) };
  }
  const feature = build.features.find(entry => entry.id === featureId);
  if (!feature) return build;
  if (poolId) {
    const next = replaceFeature(build, featureId, current => ({ ...current, poolIds: current.poolIds?.filter(id => id !== poolId) }));
    if (pcCostPools(build, feature).has(poolId) || poolSharers(next, poolId, featureId).length) return next;
    return { ...next, pools: next.pools.filter(entry => entry.id !== poolId) };
  }
  if (!config) return build;
  const id = newLocalId("pool") as PcManualPoolId;
  return {
    ...replaceFeature(build, featureId, current => ({ ...current, poolIds: [...(current.poolIds ?? []), id] })),
    pools: [...build.pools, poolFromConfig(id, feature.name, feature.source, config)],
  };
}
