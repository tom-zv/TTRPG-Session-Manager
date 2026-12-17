import type { RowDataPacket } from "mysql2";
import type { SqlExecutor } from "src/db.js";
import type { ActionRun, PcAuthorityFact } from "src/services/encounters/dnd5e/history/actionRecord.js";

/** Read only the live pairs, never the sheet payload. A claim always starts a new run or instance. */
export async function readBindings(db: SqlExecutor, run: ActionRun): Promise<PcAuthorityFact[]> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT entity_id, bound_instance_id FROM dnd5e.pc_sheets
     WHERE bound_encounter_id = ? AND bound_instance_id IS NOT NULL FOR SHARE`,
    [run.encounterId],
  );
  return rows.map(row => ({
    kind: "bound", entityId: row.entity_id, encounterId: run.encounterId, instanceId: row.bound_instance_id,
    bindingGeneration: `${run.runId}:${run.encounterId}:${row.bound_instance_id}`,
  }));
}
