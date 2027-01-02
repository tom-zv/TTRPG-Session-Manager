import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import { PC_EFFECT_MARK, type PcBuild, type PcFeature, type PcPoolId, type PcPoolView } from "shared/DTO/pcSheets/types.js";

export type PcPactRecoveryMode = NonNullable<PcCatalogMetadata["pactRecovery"]>;

/**
 * Server-owned on a linked feature's `applied`: `effect.pactRecovery=half` (Magical Cunning) or
 * `effect.pactRecovery=all` (Eldritch Master). `pcWithOptionMarks` writes it on first link and Update.
 */
export const PC_PACT_RECOVERY_MARK = `${PC_EFFECT_MARK}pactRecovery=`;

export const pcPactRecoveryMark = (mode: PcPactRecoveryMode): string => `${PC_PACT_RECOVERY_MARK}${mode}`;

export function pcPactRecoveryOf({ applied = [] }: Pick<PcFeature["source"], "applied">): PcPactRecoveryMode | undefined {
  for (const mark of applied) {
    if (!mark.startsWith(PC_PACT_RECOVERY_MARK)) continue;
    const mode = mark.slice(PC_PACT_RECOVERY_MARK.length);
    if (mode === "half" || mode === "all") return mode;
  }
  return undefined;
}

export interface PcPactRecovery {
  pactPool: PcPoolView;
  mode: PcPactRecoveryMode;
  maximum: number;
  restores: number;
}

/**
 * Pact Magic slot recovery offered by spending one use of `poolId` (Magical Cunning / Eldritch Master).
 * A second feature on the same Pact Magic class carrying `effect.pactRecovery=all` upgrades `half` to `all`.
 */
export function pcPactRecovery(build: PcBuild, pools: readonly PcPoolView[], poolId: PcPoolId): PcPactRecovery | undefined {
  const poolDef = build.pools.find(pool => pool.id === poolId);
  const owner = build.features.find(feature => feature.poolIds?.includes(poolId) && pcPactRecoveryOf(feature.source) !== undefined)
    ?? (poolDef?.source.catalogId !== undefined ? build.features.find(feature =>
      feature.source.catalogId === poolDef.source.catalogId
      && (feature.classId === undefined || poolDef.scaling?.classId === undefined || feature.classId === poolDef.scaling.classId)
      && pcPactRecoveryOf(feature.source) !== undefined) : undefined);
  if (!owner) return undefined;
  const ownMode = pcPactRecoveryOf(owner.source);
  if (!ownMode) return undefined;

  const pactPools = pools.filter(pool => pool.kind === "pact");
  const classId = owner.classId ?? poolDef?.scaling?.classId;
  const pactPool = classId !== undefined
    ? pactPools.find(pool => pool.classId === classId)
    : pactPools.length === 1 ? pactPools[0] : undefined;
  if (!pactPool || pactPool.capacity < 1) return undefined;

  const upgraded = ownMode === "half" && build.features.some(other =>
    other.id !== owner.id
    && pcPactRecoveryOf(other.source) === "all"
    && (other.classId !== undefined ? other.classId === pactPool.classId : pactPools.length === 1));
  const mode: PcPactRecoveryMode = upgraded ? "all" : ownMode;
  const maximum = mode === "all" ? pactPool.capacity : Math.ceil(pactPool.capacity / 2);
  const restores = Math.min(pactPool.spent, maximum);
  return { pactPool, mode, maximum, restores };
}
