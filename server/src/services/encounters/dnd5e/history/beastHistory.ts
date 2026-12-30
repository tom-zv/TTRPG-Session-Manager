import type { PrimalBeast } from "shared/DTO/pcSheets/ranger.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { readPcSheetRow, type PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import type { PoolFact } from "src/api/pcSheets/pcReactionUse.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRecord } from "./actionRecord.js";
import type { FieldReplay } from "./fieldReplay.js";

type Body = { beast: PrimalBeast; vanished: boolean };
const body = (play?: PcPlayState | null): Body | undefined => {
  const beast = play?.primalBeast ?? play?.beastOnReset;
  return beast && { beast, vanished: !play?.primalBeast };
};

export interface BeastChange {
  entityId: number;
  instanceId: number;
  buildRevision: number;
  before: Body;
  after: Body;
  /** Present even for a deliberate action with no pool. Casts have their own payment. */
  pools?: PoolFact[];
  cast?: true;
}

export function beastChange(entityId: number, instanceId: number, row: PcSheetRow, next: PcPlayState, pools?: PoolFact[], cast = false): BeastChange | undefined {
  const before = body(row.play);
  const after = body(next);
  if (!before || !after || sameJson(before, after)) return;
  return { entityId, instanceId, buildRevision: row.buildRevision, before, after, ...(pools && { pools }), ...(cast && { cast: true }) };
}

export function putBeast(play: PcPlayState, state: Body): PcPlayState {
  const next = { ...play };
  delete next.primalBeast;
  delete next.beastOnReset;
  if (state.vanished) next.beastOnReset = state.beast;
  else next.primalBeast = state.beast;
  return next;
}

export async function beastStands(db: SqlExecutor, actions: readonly ActionRecord[], lock = false) {
  const stands = new Map<number, { buildRevision: number; body?: Body }>();
  for (const id of new Set(actions.flatMap(row => row.beasts?.map(change => change.entityId) ?? []))) {
    const row = await readPcSheetRow(db, id, lock);
    stands.set(id, { buildRevision: row.buildRevision, body: body(row.play) });
  }
  return stands;
}

const health = ({ hp, tempHp, returning, returnRound }: PrimalBeast) => ({ hp, tempHp, returning, returnRound });

/** An order never owns HP. A revival does, so a later wound cannot be erased to refund the slot.
 * Keep the whole walk of a changed field, including its paired debit, across Rewind and Redo. */
export function planBeastChanges(stands: Awaited<ReturnType<typeof beastStands>> | undefined, ordered: readonly ActionRecord[], replay: FieldReplay) {
  const results = new Map<number, Body>();
  for (const action of ordered) {
    const changes = action.beasts ?? [];
    for (const change of replay.redo ? changes : [...changes].reverse()) {
      const { entityId, before, after } = change;
      const stand = stands?.get(entityId);
      const current = stand?.body;
      const field = replay.field(entityId, "beast/" + before.beast.stamp);
      field.check(!!current && current.beast.stamp === before.beast.stamp && current.beast.classId === before.beast.classId
        && current.beast.featureId === before.beast.featureId && stand?.buildRevision === change.buildRevision);
      if (change.pools || change.cast) field.pair(replay.payment(entityId, action.operationId));
      if (!current) continue;
      const turn = (state: Body) => [state.beast.turn ?? null, state.vanished];
      field.walk(turn(current), turn(before), turn(after));
      const end = replay.redo ? after : before;
      const beast = { ...(results.get(entityId) ?? current).beast };
      if (end.beast.turn) beast.turn = end.beast.turn;
      else delete beast.turn;
      if (!sameJson(health(before.beast), health(after.beast))) {
        const hp = replay.field(entityId, "beastHealth/" + before.beast.stamp);
        hp.pair(field);
        hp.walk(health(current.beast), health(before.beast), health(after.beast));
        beast.hp = end.beast.hp;
        delete beast.returning;
        delete beast.returnRound;
        if (end.beast.returning) beast.returning = true;
        if (end.beast.returnRound !== undefined) beast.returnRound = end.beast.returnRound;
      }
      results.set(entityId, { beast, vanished: end.vanished });
    }
  }
  return () => {
    for (const [id, { beast }] of results) if (replay.field(id, "beast/" + beast.stamp).kept) results.delete(id);
    return results;
  };
}
