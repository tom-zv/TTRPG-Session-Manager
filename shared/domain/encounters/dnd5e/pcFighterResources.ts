import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { PC_EFFECT_MARK, type PcBuild, type PcClass, type PcOrigin, type PcPoolDefinition, type PcPoolId } from "shared/DTO/pcSheets/types.js";

export const FIGHTER_USE_MARK = PC_EFFECT_MARK + "fighterUse=";

export const FIGHTER_USES = ["master", "superiority", "enemy", "relentless"] as const;
export type FighterUse = typeof FIGHTER_USES[number];

export function fighterUseMarks(option: PcCatalogOptionDetail): string[] {
  const rule = option.metadata.fighterUse;
  return rule && option.origin === "imported" ? [FIGHTER_USE_MARK + rule] : [];
}

const holds = (origin: PcOrigin | undefined, rule: FighterUse) => origin?.applied?.includes(FIGHTER_USE_MARK + rule);
const has = (build: PcBuild, owner: PcClass, rule: FighterUse) =>
  build.features.some(feature => feature.classId === owner.id && holds(feature.source, rule));

/** Resolve the original grant, never a detached counter or a borrower of the same dice. */
function counter(build: PcBuild, owner: PcClass, rule: FighterUse, key: string): PcPoolDefinition | undefined {
  const matches = build.pools.filter(pool => pool.resourceKey === key && pool.scaling?.classId === owner.id
    && build.features.some(feature => feature.classId === owner.id && holds(feature.source, rule)
      && feature.poolIds?.includes(pool.id) && feature.source.catalogId === pool.source.catalogId));
  return matches.length === 1 ? matches[0] : undefined;
}

export function pcRelentless(build: PcBuild, poolId: PcPoolId): boolean {
  return build.classes.some(owner => owner.level >= 15 && holds(owner.subclass, "master") && has(build, owner, "relentless")
    && counter(build, owner, "superiority", "superiority-dice")?.id === poolId);
}

export interface FighterExchange {
  payerId: PcPoolId;
  cost: string;
}

/** The pressed counter chooses the feature. Only its own class can supply the payment. */
export function pcFighterExchange(build: PcBuild, poolId: PcPoolId): FighterExchange | undefined {
  const pool = build.pools.find(entry => entry.id === poolId);
  const owner = build.classes.find(entry => entry.id === pool?.scaling?.classId);
  if (!owner) return;
  if (owner.level >= 7 && holds(owner.subclass, "master") && counter(build, owner, "enemy", "know-your-enemy")?.id === poolId) {
    const dice = counter(build, owner, "superiority", "superiority-dice");
    if (dice) return { payerId: dice.id, cost: "Superiority Die" };
  }
}
