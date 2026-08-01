import type { PcBuild, PcFeatureGrant, PcGrantId, PcManualPoolId, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { newLocalId, poolFromConfig, reconfigurePool, replaceGrant, type ResourceConfig } from "./buildChanges.js";

/** The grant's own pools. Generated ones (slots, Hit Dice) are configured by the class. */
export const grantManualPools = (build: PcBuild, grant: PcFeatureGrant): PcPoolDefinition[] =>
  (grant.poolIds ?? []).flatMap(id => build.pools.filter(pool => pool.id === id));

/** Names of the other features and spells that spend this pool. */
export const poolSharers = (build: PcBuild, poolId: PcManualPoolId, grantId: PcGrantId): string[] => [
  ...build.features.filter(entry => entry.id !== grantId && entry.poolIds?.includes(poolId)).map(entry => entry.name),
  ...build.spellSources.flatMap(source => source.spells.filter(spell => spell.freeUsePoolId === poolId).map(spell => spell.name)),
];

/**
 * One pool's saved uses: reconfigured from the form's `opening` values, newly tracked (no `poolId`), or
 * no longer tracked by this grant (no `config`). An untracked pool goes only if nothing else spends it.
 */
export function applyUses(build: PcBuild, grantId: PcGrantId, poolId: PcManualPoolId | undefined, config?: ResourceConfig, opening?: ResourceConfig): PcBuild {
  if (poolId && config) {
    return { ...build, pools: build.pools.map(entry => (entry.id === poolId ? reconfigurePool(entry, config, opening) : entry)) };
  }
  if (poolId) {
    const next = replaceGrant(build, grantId, grant => ({ ...grant, poolIds: grant.poolIds?.filter(id => id !== poolId) }));
    return poolSharers(next, poolId, grantId).length > 0 ? next : { ...next, pools: next.pools.filter(entry => entry.id !== poolId) };
  }
  const grant = build.features.find(entry => entry.id === grantId);
  if (!config || !grant) return build;
  const id = newLocalId("pool") as PcManualPoolId;
  return {
    ...replaceGrant(build, grantId, current => ({ ...current, poolIds: [...(current.poolIds ?? []), id] })),
    pools: [...build.pools, poolFromConfig(id, grant.name, grant.source, config)],
  };
}
