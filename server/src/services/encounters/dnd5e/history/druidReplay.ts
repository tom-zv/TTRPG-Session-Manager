import type { PcDruidShape } from "shared/DTO/pcSheets/druid.js";
import { sameJson } from "shared/domain/sameJson.js";
import type { FieldGear } from "src/api/pcSheets/artificerReaction.js";
import type { ActionRecord } from "./actionRecord.js";
import { fields, type DruidChange, type DruidStand } from "./druidHistory.js";
import type { FieldReplay, ReplayField } from "./fieldReplay.js";

type State = DruidChange["before"];

function available(shape: PcDruidShape | undefined, stand: DruidStand) {
  if (shape?.form === "fluid") return !!shape.fluidAt && shape.fluidAt === stand.fluidAt;
  if (shape?.form === "guardian") return !!shape.guardianAt && shape.guardianAt === stand.guardianAt;
  return typeof shape?.form !== "number" || stand.knownCount === undefined || shape.form < stand.knownCount;
}

/** Each field of the journal is one independent edit, paired with what it cost. */
export function planDruidChanges(
  stands: ReadonlyMap<number, DruidStand> | undefined, ordered: readonly ActionRecord[], replay: FieldReplay,
) {
  const edits: { entityId: number; field: ReplayField; key: keyof State; to: State }[] = [];
  for (const action of ordered) {
    const changes = action.druid ?? [];
    for (const change of replay.redo ? changes : [...changes].reverse()) {
      const { before, after, entityId } = change;
      const stand = stands?.get(entityId);
      if (!stand) return "resource";
      const valid = stand.buildRevision === change.buildRevision;
      const payment = change.use || change.pools.length ? replay.payment(entityId, action.operationId) : undefined;
      payment?.check(valid);
      const to = replay.redo ? after : before;
      for (const key of fields) {
        if (sameJson(before[key], after[key])) continue;
        const field = replay.field(entityId, "druid/" + key);
        field.check(valid);
        field.walk(stand.state[key], before[key], after[key]);
        if (payment) field.pair(payment);
        if (key === "shape") {
          field.check(available(to.shape, stand));
          // A player explicitly leaving a restored form invalidates Redo of its removal.
          if (replay.redo && before.shape?.form !== after.shape?.form) field.strict = true;
        }
        edits.push({ entityId, field, key, to });
      }
    }
  }
  return () => {
    const states = new Map<number, State>();
    for (const { field, entityId, key, to } of edits) {
      if (field.kept) continue;
      const state = states.get(entityId) ?? { ...stands!.get(entityId)!.state };
      if (to[key] === undefined) delete state[key];
      else Object.assign(state, { [key]: to[key] });
      states.set(entityId, state);
    }
    for (const [entityId, state] of states) if (sameJson(state, stands!.get(entityId)!.state)) states.delete(entityId);
    return states;
  };
}

/** The armor check at each raise sees exactly the form transitions accepted for Redo. */
export function replayDruidGear(gear: FieldGear, { before, after, entityId }: DruidChange, replay: FieldReplay) {
  for (const key of ["shape", "dropped"] as const) {
    if (!sameJson(before[key], after[key]) && !replay.field(entityId, "druid/" + key).kept) {
      Object.assign(gear, { [key]: after[key] });
    }
  }
}
