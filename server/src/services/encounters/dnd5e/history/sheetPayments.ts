import type { KeptPool } from "shared/DTO/encounterHistory.js";
import type { PcPoolId, PcSlotPoolId } from "shared/DTO/pcSheets/types.js";
import type { PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import type { ActionRecord } from "./actionRecord.js";
import type { FieldReplay, ReplayField } from "./fieldReplay.js";
import { wizardPayments } from "./wizardHistory.js";
import type { ReversalContext } from "./planReversal.js";

/** Only deliberate uses require access. Include the named reaction once, even with
 * several class journals or a retained slot. A hit can pay for several recipients. */
export function sheetPayments(action: ActionRecord) {
  return [
    ...(action.sheetUse ? [action.sheetUse] : []),
    ...action.druid?.filter(row => row.use === "druid" || row.pools.length) ?? [],
    ...wizardPayments(action),
  ];
}

/** Shared by the consistent read and the locked commit. */
export function paymentOwners(action: ActionRecord) {
  return sheetPayments(action).map(use => use.entityId);
}

interface PoolWalk {
  field: ReplayField;
  end: PoolStand;
}

export function planPools(context: ReversalContext, ordered: readonly ActionRecord[], replay: FieldReplay) {
  const walks = new Map<number, Map<PcPoolId, PoolWalk>>();
  const created = new Map<number, Map<PcSlotPoolId, { field: ReplayField; end: number }>>();
  for (const action of ordered) {
    for (const use of sheetPayments(action)) {
      const { entityId, pools } = use;
      const made = "created" in use ? use.created : undefined;
      if (!pools.length && !context.mayReadCast?.(entityId)) return "forbidden";
      const payment = replay.payment(entityId, action.operationId);
      const group = walks.get(entityId) ?? new Map<PcPoolId, PoolWalk>();
      walks.set(entityId, group);
      const slots = made && context.createdOf?.(entityId, made.poolId);
      if (made) {
        if (slots === undefined) return "forbidden";
        const field = replay.field(entityId, `created/${made.poolId}`);
        field.pair(payment);
        field.walk(slots && slots.count, made.before, made.after);
        const counts = created.get(entityId) ?? new Map<PcSlotPoolId, { field: ReplayField; end: number }>();
        created.set(entityId, counts.set(made.poolId, { field, end: replay.redo ? made.after : made.before }));
      }
      for (const { poolId, before, after } of replay.redo ? pools : [...pools].reverse()) {
        const own = context.poolOf?.(entityId, poolId);
        // The level of a made slot can have no pool of its own.
        const stand = own === null && made?.poolId === poolId ? slots : own;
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
    const slots = new Map([...created].map(([entityId, counts]) =>
      [entityId, new Map([...counts].flatMap(([poolId, { field, end }]) => field.kept ? [] : [[poolId, end] as const]))] as const));
    return { pools, kept, created: slots };
  };
}
