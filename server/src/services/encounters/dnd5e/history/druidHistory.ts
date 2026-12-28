import type { PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import type { SqlExecutor } from "src/db.js";
import { readPcSheetRow, type PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import type { PoolFact } from "src/api/pcSheets/pcReactionUse.js";
import type { ActionRecord } from "./actionRecord.js";

// No Beast snapshots, spell links, feature text or inventories in the journal. An index names a form already known.
// A rest cannot replace that form while bound and a Build change invalidates the old indices.
const fields = ["shape", "covered", "clocks", "summonsExpired", "dropped", "tree", "spiritHp", "symbiosis", "zombies", "totem", "constellation", "sanctuary",
  "sea", "step", "primalStrike", "resurgenceUsed", "lunar", "call", "strikes", "beastUses"] as const;
const privateFields = [...fields, "symbiosisOnReset"] as const;
type Snapshot = Pick<PcSheetRow, "play" | "symbiosisOnReset">;
type State = Pick<PcDruidPlay, typeof fields[number]> & Pick<Snapshot, "symbiosisOnReset">;

interface Stand {
  buildRevision: number;
  fluidAt?: number;
  guardianAt?: number;
  state: State;
}

export interface DruidChange {
  entityId: number;
  instanceId: number;
  buildRevision: number;
  before: State;
  after: State;
  pools: PoolFact[];
}

function status({ play, symbiosisOnReset }: Snapshot): State {
  const state = play?.druid;
  return {
    ...(state && Object.fromEntries(fields.flatMap(key => state[key] === undefined ? [] : [[key, state[key]]]))),
    ...(symbiosisOnReset && { symbiosisOnReset }),
  };
}

export function druidChange(
  entityId: number, instanceId: number, row: PcSheetRow, next: Snapshot, pools: PoolFact[] = [],
): DruidChange | undefined {
  const before = status(row);
  const after = status(next);
  if (pools.length || !sameJson(before, after)) return { entityId, instanceId, buildRevision: row.buildRevision, before, after, pools };
}

/** Only input to the server's reversal check. Incapacitation can end a form even on somebody else's hit. */
export async function druidStands(db: SqlExecutor, history: readonly ActionRecord[], locked = false) {
  const stands = new Map<number, Stand>();
  for (const { druid } of history) for (const { entityId } of druid ?? []) {
    if (stands.has(entityId)) continue;
    const row = await readPcSheetRow(db, entityId, locked);
    stands.set(entityId, { buildRevision: row.buildRevision, fluidAt: row.play?.druid?.fluid?.at,
      guardianAt: row.play?.druid?.guardian?.at, state: status(row) });
  }
  return stands;
}

/** Reverse the fields the board changed, in order. A later sheet edit of one of those fields wins. */
export function reverseDruidChanges(
  stands: ReadonlyMap<number, Stand> | undefined, targets: readonly ActionRecord[], redo: boolean,
) {
  const states = new Map<number, State>();
  for (const action of redo ? targets : [...targets].reverse()) {
    const changes = action.druid ?? [];
    for (const change of redo ? changes : [...changes].reverse()) {
      const { entityId, before, after, buildRevision } = change;
      const stand = stands?.get(entityId);
      if (!stand || stand.buildRevision !== buildRevision) return;
      const state = { ...(states.get(entityId) ?? stand.state) };
      const [from, to] = redo ? [before, after] : [after, before];
      if (to.shape?.form === "fluid" && to.shape.fluidAt !== stand.fluidAt) return;
      if (to.shape?.form === "guardian" && to.shape.guardianAt !== stand.guardianAt) return;
      for (const key of privateFields) {
        if (sameJson(from[key], to[key])) continue;
        if (!sameJson(state[key], from[key])) return;
        if (to[key] === undefined) delete state[key];
        else Object.assign(state, { [key]: to[key] });
      }
      states.set(entityId, state);
    }
  }
  return states;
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

/** A sheet can pay for an ordinary board result (healing, temporary HP or a reaction mark). */
export function sheetPayments({ sheetUse, druid }: Pick<ActionRecord, "sheetUse" | "druid">) {
  return [...sheetUse ? [sheetUse] : [], ...druid ?? []].filter(cost => cost.pools.length);
}
