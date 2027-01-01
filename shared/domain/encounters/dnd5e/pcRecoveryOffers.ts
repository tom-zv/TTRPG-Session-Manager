import type {
  PcBuild, PcInventoryRow, PcPlayState, PcPoolDefinition, PcPoolId, PcPoolView, PcRecoveryOffer,
  PcOptionalRecovery, PcRecoveryOfferView, PcRecoveryRule, PcRestKind, PcSheetVitals,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { poolCapacity, poolUnlimited } from "./pcClassRules.js";
import { pcFeatureDice } from "./pcFeatureDice.js";
import { hasMysticSlot } from "./pcMonk/mysticFocus.js";
import { projectItemEffects } from "./pcItemEffects.js";
import { isPcInteger, pcActiveRecovery, pcCapacityContext, pcPoolSpent, pcPoolUsed, pcRecoveryOwner } from "./pcSheet.js";

export type RecoveryBuild = Pick<PcBuild, "classes" | "pools" | "proficiencyOverride" | "story"> & Partial<Pick<PcBuild, "features">>;
type OptionalRule = Extract<PcRecoveryRule, { kind: "optional" }>;

interface Recovery {
  pool: PcPoolDefinition;
  allowance: PcPoolDefinition;
  level: number;
  rule: OptionalRule;
}

/** Both the resource key within its class and the command's allowance ID must resolve unambiguously. */
function recoveries(build: RecoveryBuild, on: OptionalRule["on"]) {
  const matches = new Map<PcPoolId, Recovery | undefined>();
  const ownerOf = (pool: PcPoolDefinition) => pcRecoveryOwner(pool, build.classes, build.features);
  for (const pool of build.pools) {
    const owner = ownerOf(pool);
    if (!owner) continue;
    for (const rule of pcActiveRecovery(pool, build.classes, build.features)) {
      if (rule.kind !== "optional" || rule.on !== on) continue;
      // AU Ever-Ready Shot is limited by the Start offer itself. Its own pool ID identifies
      // the answer, so accepting never needs a second counter or a rest to enable it again.
      if (on === "initiative" && rule.allowance === "ever-ready-shot" && pool.resourceKey === "arcane-shot") {
        matches.set(pool.id, matches.has(pool.id) ? undefined : { pool, allowance: pool, rule, level: owner.level });
        continue;
      }
      const providers = build.pools.filter(entry => entry.resourceKey === rule.allowance && ownerOf(entry) === owner);
      const [allowance] = providers;
      if (providers.length !== 1 || allowance.id === pool.id) continue;
      const resets = pcActiveRecovery(allowance, build.classes, build.features);
      if (!resets.some(reset => reset.on === "long" && (reset.kind === "all" || (reset.kind === "fixed" && !reset.condition)))
        || resets.some(reset => reset.on === "short" || reset.on === "initiative")) continue;
      matches.set(allowance.id, matches.has(allowance.id) ? undefined : { pool, allowance, rule, level: owner.level });
    }
  }
  return matches;
}

function amount({ rule, level, pool, allowance }: Recovery, used: number) {
  if (pool === allowance) return Math.min(used, 1);
  return rule.levelFactor === undefined ? used : Math.min(used, Math.floor(level * rule.levelFactor));
}

/** The same automatic recovery precedes optional uses in the sheet preview and in a completed rest. */
export function restRecovery(pool: PcPoolView, kind: PcRestKind, used = pool.spent) {
  type RestRule = Extract<PcRecoveryRule, { on: PcRestKind; kind: "all" | "choice" | "fixed" }>;
  const rules = pool.recovery.filter((rule): rule is RestRule => rule.on === kind && rule.kind !== "optional");
  const full = rules.some(rule => rule.kind === "all");
  const fixed = rules.find(rule => rule.kind === "fixed" && !rule.condition);
  const regain = full ? used : fixed?.kind === "fixed" ? Math.min(fixed.amount, used) : 0;
  return { rules, full, regain };
}

export function shortRestRecoveries(build: RecoveryBuild, pools: PcPoolView[]): PcOptionalRecovery[] {
  const choices: PcOptionalRecovery[] = [];
  for (const recovery of recoveries(build, "short").values()) {
    if (!recovery) continue;
    const pool = pools.find(entry => entry.id === recovery.pool.id);
    const allowance = pools.find(entry => entry.id === recovery.allowance.id);
    if (!pool || allowance?.capacity !== 1) continue;
    const restores = amount(recovery, pool.spent - restRecovery(pool, "short").regain);
    const unavailable = !allowance.current ? "Already used. Finish a long rest to use it again."
      : !restores ? "Nothing to recover." : undefined;
    choices.push({ poolId: pool.id, allowanceId: allowance.id, poolLabel: pool.label, allowanceLabel: allowance.label,
      restores, ...(unavailable && { unavailable }) });
  }
  return choices;
}

/** Called after automatic recovery with the vitals the encounter actually starts with. */
export function recoveryOffers(
  build: RecoveryBuild, play: PcPlayState, scores: DnD5eEntityDetails["abilityScores"],
  vitals: Pick<PcSheetVitals, "currentHp" | "fullHp">, items: readonly PcInventoryRow[] = [],
): PcRecoveryOffer[] {
  const context = pcCapacityContext(build, scores, projectItemEffects(items, [], build).modifiers);
  const offers: PcRecoveryOffer[] = [];
  for (const recovery of recoveries(build, "initiative").values()) {
    if (!recovery) continue;
    const { allowance, pool, rule } = recovery;
    if (pool !== allowance && (poolCapacity(allowance, context) !== 1 || pcPoolSpent(play.spent, allowance.id))) continue;
    const restores = poolUnlimited(pool, context) ? 0
      : amount(recovery, pcPoolUsed(play.spent, { ...pool, capacity: poolCapacity(pool, context) }));
    const metabolism = rule.healsLevelPlusDie && (vitals.currentHp < vitals.fullHp
      || hasMysticSlot({ ...build, features: build.features ?? [] }, play, pool.id));
    if (restores || metabolism) {
      offers.push({ poolId: pool.id, allowanceId: allowance.id, restores });
    }
  }
  return offers;
}

/** Stored play is JSON. Never treat a malformed or repeated allowance as permission to recover. */
export function retainedOffers(build: RecoveryBuild, play: PcPlayState) {
  if (!Array.isArray(play.offers) || !play.offers.length) return [];
  const rules = recoveries(build, "initiative");
  const offers = play.offers;
  return offers.flatMap(offer => {
    const recovery = rules.get(offer?.allowanceId);
    return recovery && recovery.pool.id === offer.poolId && Object.keys(offer).length === 3 && isPcInteger(offer.restores)
      && (offer.restores > 0 || recovery.rule.healsLevelPlusDie)
      && amount(recovery, offer.restores) === offer.restores
      && offers.filter(other => other?.allowanceId === offer.allowanceId).length === 1
      ? [{ offer, recovery }] : [];
  });
}

export function recoveryOfferViews(build: PcBuild, play: PcPlayState, pools: PcPoolView[]): PcRecoveryOfferView[] {
  return retainedOffers(build, play).flatMap(({ offer, recovery }) => {
    const { poolId, allowanceId, restores } = offer;
    const { pool, allowance, rule, level } = recovery;
    if (pool === allowance) return [{ ...offer, poolLabel: pool.label, allowanceLabel: "Ever-Ready Shot" }];
    const use = pools.find(entry => entry.id === allowanceId);
    if (use?.capacity !== 1 || !use.current) return [];
    const owner = pcRecoveryOwner(allowance, build.classes, build.features);
    const feature = build.features.find(entry => entry.classId === owner?.id
      && entry.source.catalogId === allowance.source.catalogId && entry.poolIds?.includes(allowanceId));
    const healing = rule.healsLevelPlusDie && { level, die: feature && pcFeatureDice(feature, build.classes) };
    return [{ poolId, allowanceId, restores, poolLabel: pool.label, allowanceLabel: allowance.label, ...(healing && { healing }) }];
  });
}
