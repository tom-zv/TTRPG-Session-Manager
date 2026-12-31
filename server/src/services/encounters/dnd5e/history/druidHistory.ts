import type { PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import type { SqlExecutor } from "src/db.js";
import { readPcSheetRow, type PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import type { PoolFact } from "src/api/pcSheets/pcReactionUse.js";
import type { ActionRecord } from "./actionRecord.js";

// No Beast snapshots, spell links, feature text or inventories in the journal. An index names a form already known.
// A rest cannot replace that form while bound and a Build change invalidates the old indices.
export const fields = ["shape", "dropped", "spiritHp", "called", "beastUses"] as const;
type State = Pick<PcDruidPlay, typeof fields[number]>;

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
  before: State;
  after: State;
  pools: PoolFact[];
}

function status({ play }: Pick<PcSheetRow, "play">): State {
  const state = play?.druid;
  return state ? Object.fromEntries(fields.flatMap(key => state[key] === undefined ? [] : [[key, state[key]]])) : {};
}

export function druidChange(
  entityId: number, instanceId: number, row: PcSheetRow, next: Pick<PcSheetRow, "play">, pools: PoolFact[] = [], use?: DruidChange["use"],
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
  for (const key of fields) {
    if (restored[key] === undefined) delete state[key];
    else Object.assign(state, { [key]: restored[key] });
  }
  return { ...play, druid: state };
}
