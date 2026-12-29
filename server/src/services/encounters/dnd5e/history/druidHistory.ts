import type { PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import type { SqlExecutor } from "src/db.js";
import { readPcSheetRow, type PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import type { PoolFact } from "src/api/pcSheets/pcReactionUse.js";
import type { ActionRecord } from "./actionRecord.js";

// No Beast snapshots, spell links, feature text or inventories in the journal. An index names a form already known.
// A rest cannot replace that form while bound and a Build change invalidates the old indices.
const fields = ["shape", "covered", "clocks", "buried", "summonsExpired", "dropped", "tree", "spiritHp", "symbiosis", "zombies", "totem", "constellation", "sanctuary",
  "sea", "step", "primalStrike", "resurgenceUsed", "lunar", "call", "strikes", "beastUses"] as const;
export const privateFields = [...fields, "symbiosisOnReset"] as const;
type Snapshot = Pick<PcSheetRow, "play" | "symbiosisOnReset">;
type State = Pick<PcDruidPlay, typeof fields[number]> & Pick<Snapshot, "symbiosisOnReset">;

export interface DruidStand {
  knownCount?: number;
  buildRevision: number;
  fluidAt?: number;
  guardianAt?: number;
  state: State;
}

export interface DruidChange {
  entityId: number;
  instanceId: number;
  buildRevision: number;
  /** Deliberate command. A reaction's payment already lives on sheetUse. */
  use?: "druid" | "reaction" | "field" | "wizard" | "mark";
  removedGrant?: { index: number; cause: number; type: ActionRecord["appliedEvents"][number]["type"] };
  before: State;
  after: State;
  pools: PoolFact[];
}

/** Only the authority can journal expiry of the grant from this particular casting.
 * Keep every initiating event in the ordinary permission and turn-shape check. */
export function removedGuardianGrant(action: ActionRecord, index: number) {
  const event = action.appliedEvents[index];
  if (event.type !== "setTempHp") return false;
  return action.druid?.some(({ entityId, instanceId, before, after, use, removedGrant, pools }) => {
    if (!removedGrant || removedGrant.index !== index || removedGrant.cause >= index || use || pools.length
      || before.shape?.form !== "guardian" || !before.shape.guardianTemp || !before.shape.guardianAt
      || after.shape?.form === "guardian" || !sameJson(event.values, { targetId: instanceId, tempHp: 0 })
      || !action.pcAuthority.some(fact => fact.kind === "bound" && fact.instanceId === instanceId && fact.entityId === entityId)) return false;
    const trigger = action.appliedEvents[removedGrant.cause];
    if (trigger?.type !== removedGrant.type) return false;
    switch (trigger.type) {
      case "nextTurn": return before.clocks?.some(clock => clock.effect === "guardian" && clock.rounds === 1);
      case "effectChange": return [...trigger.values.affectedIds, ...trigger.values.references].includes(instanceId);
      case "damage": case "setCurrentHp": case "setDeathSaves": return trigger.values.targetId === instanceId;
      default: return false;
    }
  });
}

function status({ play, symbiosisOnReset }: Snapshot): State {
  const state = play?.druid;
  return {
    ...(state && Object.fromEntries(fields.flatMap(key => state[key] === undefined ? [] : [[key, state[key]]]))),
    ...(symbiosisOnReset && { symbiosisOnReset }),
  };
}

export function druidChange(
  entityId: number, instanceId: number, row: PcSheetRow, next: Snapshot, pools: PoolFact[] = [], use?: DruidChange["use"],
): DruidChange | undefined {
  const before = status(row);
  const after = status(next);
  if (use === "druid" || pools.length || !sameJson(before, after)) {
    return { entityId, instanceId, buildRevision: row.buildRevision, before, after, pools, ...(use && { use }) };
  }
}

/** Only input to the server's reversal check. Incapacitation can end a form even on somebody else's hit. */
export async function druidStands(db: SqlExecutor, history: readonly ActionRecord[], locked = false) {
  const stands = new Map<number, DruidStand>();
  for (const { druid } of history) for (const { entityId } of druid ?? []) {
    if (stands.has(entityId)) continue;
    const row = await readPcSheetRow(db, entityId, locked);
    stands.set(entityId, { buildRevision: row.buildRevision, knownCount: row.play?.druid?.known.length ?? 0, fluidAt: row.play?.druid?.fluid?.at,
      guardianAt: row.play?.druid?.guardian?.at, state: status(row) });
  }
  return stands;
}

export function restoreDruidState(play: PcPlayState, restored?: State): PcPlayState {
  if (!play.druid || !restored) return play;
  const state = { ...play.druid };
  // Only the public Druid fields belong on the sheet. Its private reset source is written separately.
  for (const key of fields) {
    if (restored[key] === undefined) delete state[key];
    else Object.assign(state, { [key]: restored[key] });
  }
  return { ...play, druid: state };
}
