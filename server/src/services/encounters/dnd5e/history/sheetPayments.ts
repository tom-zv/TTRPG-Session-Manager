import type { KeptPool } from "shared/DTO/encounterHistory.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import type { PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import type { ActionRecord } from "./actionRecord.js";
import { artificerFieldUsers } from "./artificerFieldReplay.js";
import type { FieldReplay, ReplayField } from "./fieldReplay.js";
import { wizardPayments } from "./wizardHistory.js";
import { masteryPayments } from "./monkHistory.js";
import type { ReversalContext } from "./planReversal.js";

/** Only deliberate uses require access. Include the named reaction once, even with
 * several class journals or a retained slot. A hit can pay for several recipients. */
export function sheetPayments(action: ActionRecord) {
  return [
    ...(action.sheetUse ? [action.sheetUse] : []),
    ...action.druid?.filter(row => row.use === "druid" || row.pools.length) ?? [],
    ...action.beasts?.flatMap(({ entityId, instanceId, pools }) => pools ? [{ entityId, instanceId, pools }] : []) ?? [],
    ...masteryPayments(action),
    ...action.paladin?.flatMap(({ entityId, instanceId, pools }) => pools ? [{ entityId, instanceId, pools }] : []) ?? [],
    ...wizardPayments(action),
  ];
}

/** Shared by the consistent read and the locked commit. */
export function paymentOwners(action: ActionRecord) {
  return [...sheetPayments(action).map(use => use.entityId), ...artificerFieldUsers(action)];
}

interface PoolWalk {
  field: ReplayField;
  end: PoolStand;
}

export function planPools(context: ReversalContext, ordered: readonly ActionRecord[], replay: FieldReplay) {
  const walks = new Map<number, Map<PcPoolId, PoolWalk>>();
  for (const action of ordered) {
    for (const { entityId, pools } of sheetPayments(action)) {
      if (!pools.length && !context.mayReadCast?.(entityId)) return "forbidden";
      const payment = replay.payment(entityId, action.operationId);
      const group = walks.get(entityId) ?? new Map<PcPoolId, PoolWalk>();
      walks.set(entityId, group);
      for (const { poolId, before, after } of replay.redo ? pools : [...pools].reverse()) {
        const stand = context.poolOf?.(entityId, poolId);
        if (stand === undefined) return "forbidden";
        const field = replay.track(entityId, "pool/" + poolId);
        field.pair(payment);
        field.walk(stand && { spent: stand.spent, at: stand.at }, before, after);
        if (replay.previous?.kept?.some(row => row.entityId === entityId && row.poolId === poolId)) field.kept = true;
        group.set(poolId, { field, end: replay.redo ? after : before });
      }
    }
  }
  return () => {
    const pools = new Map<number, Map<PcPoolId, PoolStand>>();
    const kept: KeptPool[] = [];
    for (const [entityId, changes] of walks) for (const [poolId, { field, end }] of changes) {
      if (field.kept) kept.push({ entityId, poolId });
      else pools.set(entityId, (pools.get(entityId) ?? new Map<PcPoolId, PoolStand>()).set(poolId, end));
    }
    kept.sort((a, b) => a.entityId - b.entityId || (a.poolId < b.poolId ? -1 : 1));
    return { pools, kept };
  };
}
