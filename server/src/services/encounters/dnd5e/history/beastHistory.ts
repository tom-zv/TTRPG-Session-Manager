import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRecord } from "./actionRecord.js";
import type { FieldReplay } from "./fieldReplay.js";

/** The Ranger died on the board and took this body with them. `stamp` names the body. */
export interface BeastChange {
  entityId: number;
  instanceId: number;
  stamp: number;
}

export const presentCompanion = ({ primalBeast, drake }: PcPlayState) => primalBeast ?? drake;

/** Kept aside for an encounter reset or a correction of the death. */
export function hideCompanion(play: PcPlayState): PcPlayState {
  const { primalBeast, drake, ...next } = play;
  return { ...next, ...(primalBeast && { beastOnReset: primalBeast }), ...(drake && { drakeOnReset: drake }) };
}

export function showCompanion(play: PcPlayState): PcPlayState {
  const { beastOnReset, drakeOnReset, ...next } = play;
  const primalBeast = play.primalBeast ?? beastOnReset;
  const drake = play.drake ?? drakeOnReset;
  return { ...next, ...(primalBeast && { primalBeast }), ...(drake && { drake }) };
}

/** A sheet that leaves its encounter keeps no hidden body. Only a reset brings it back. */
export function releaseCompanion(play: PcPlayState, reset: boolean): PcPlayState {
  if (!play.beastOnReset && !play.drakeOnReset) return play;
  if (reset) return showCompanion(play);
  const next = { ...play };
  delete next.beastOnReset;
  delete next.drakeOnReset;
  return next;
}

export async function beastStands(db: SqlExecutor, actions: readonly ActionRecord[], lock = false) {
  const stands = new Map<number, PcPlayState | null>();
  const ids = new Set(actions.flatMap(({ sheetUse, beasts }) =>
    [...(sheetUse?.drake ? [sheetUse.entityId] : []), ...(beasts ?? []).map(row => row.entityId)]));
  for (const id of ids) stands.set(id, (await readPcSheetRow(db, id, lock)).play);
  return stands;
}

/** Whether each touched body ends hidden. Another body in its place keeps what the sheet shows now. */
export function planBeastChanges(stands: Awaited<ReturnType<typeof beastStands>> | undefined, ordered: readonly ActionRecord[],
  replay: FieldReplay) {
  const edits: (() => void)[] = [];
  const results = new Map<number, boolean>();
  for (const { sheetUse, beasts } of ordered) {
    // A Reaction used beside a drake needs the same living drake again.
    if (replay.redo && sheetUse?.drake) {
      const drake = stands?.get(sheetUse.entityId)?.drake;
      const { stamp, classId, featureId } = sheetUse.drake;
      replay.require(!!drake?.hp && drake.stamp === stamp && drake.classId === classId && drake.featureId === featureId);
    }
    for (const { entityId, stamp } of beasts ?? []) {
      const play = stands?.get(entityId);
      const present = play && presentCompanion(play);
      const hidden = play?.beastOnReset ?? play?.drakeOnReset;
      const step = replay.field(entityId, `beast/${stamp}/vanished`);
      step.check((present ?? hidden)?.stamp === stamp);
      step.walk(!present, false, true);
      edits.push(() => { if (!step.kept) results.set(entityId, replay.redo); });
    }
  }
  return () => {
    for (const edit of edits) edit();
    return results;
  };
}
