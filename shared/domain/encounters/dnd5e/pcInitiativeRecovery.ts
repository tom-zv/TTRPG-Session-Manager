import type { PcInventoryRow, PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { poolCapacity, poolUnlimited } from "./pcClassRules.js";
import { projectItemEffects } from "./pcItemEffects.js";
import { pcActiveRecovery, pcCapacityContext, pcPoolUsed } from "./pcSheet.js";
import type { RecoveryBuild } from "./pcRecoveryOffers.js";
import { setSpentCount } from "./pcPoolCounts.js";

/** Apply the strongest eligible recovery to each starting balance. An unchanged play needs no write. */
export function recoverPcInitiative(
  build: RecoveryBuild, play: PcPlayState, scores: DnD5eEntityDetails["abilityScores"], items: readonly PcInventoryRow[] = [],
): PcPlayState {
  const context = pcCapacityContext(build, scores, projectItemEffects(items, [], build).modifiers);
  let spent = play.spent;
  for (const pool of build.pools) {
    const rules = pcActiveRecovery(pool, build.classes, build.features).filter(rule => rule.on === "initiative" && rule.kind !== "optional");
    // A counter without a limit is not counted: its stored count waits for a level below the limit's.
    if (!rules.length || poolUnlimited(pool, context)) continue;
    const capacity = poolCapacity(pool, context);
    const used = pcPoolUsed(play.spent, { ...pool, capacity });
    const current = Math.max(0, capacity - used);
    let target = current;
    for (const rule of rules) {
      if (rule.kind === "fixed" && rule.whenEmpty && current > 0) continue;
      target = Math.max(target, rule.kind === "floor" ? rule.amount : current + rule.amount);
    }
    const remaining = Math.min(capacity, target);
    if (remaining <= current) continue;
    if (spent === play.spent) spent = { ...spent };
    setSpentCount(spent, pool.id, capacity - remaining);
  }
  return spent === play.spent ? play : { ...play, spent };
}
