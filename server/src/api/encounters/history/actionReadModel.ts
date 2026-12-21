import type { RowDataPacket } from "mysql2";
import { type EncounterPhase, isEncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRun, PcAuthorityFact } from "src/services/encounters/dnd5e/history/actionRecord.js";

export interface HistoryAccess {
  /** The campaign exists and is not archived. */
  active: boolean;
  /** The encounter is the one its campaign's players are shown. */
  current: boolean;
  member: boolean;
}

/**
 * What a read of the board depends on for access, without a lock a live commit would wait for. One
 * statement, so the phase, run and selection are from the same moment. Null without the encounter.
 * `runId` is null until the fight records an action, as in one from before runs existed.
 */
export async function readAccess(
  db: SqlExecutor, encounterId: number, userId: number,
): Promise<HistoryAccess & { phase: EncounterPhase; runId: string | null } | null> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT c.archived_at IS NULL AS active,
            EXISTS (SELECT 1 FROM core.campaign_current_encounters s
                    WHERE s.campaign_id = c.id AND s.encounter_id = e.id) AS current,
            EXISTS (SELECT 1 FROM core.campaign_members m
                    WHERE m.campaign_id = c.id AND m.user_id = ?) AS member,
            JSON_UNQUOTE(JSON_EXTRACT(b.snapshot, '$.phase')) AS phase,
            JSON_EXTRACT(b.snapshot, '$.currentRound') > 0 AS fighting,
            (SELECT r.run_id FROM dnd5e.encounter_action_runs r WHERE r.encounter_id = e.id) AS run_id
     FROM core.encounters e
     JOIN core.campaigns c ON c.id = e.campaign_id
     JOIN dnd5e.encounter_snapshots b ON b.encounter_id = e.id
     WHERE e.id = ?`,
    [userId, encounterId],
  );
  const row = rows[0];
  if (!row) return null;
  const phase: unknown = row.phase;
  return {
    active: Boolean(row.active), current: Boolean(row.current), member: Boolean(row.member),
    // Snapshots from before phases existed, as normalizeDnD5eEncounterState reads them.
    phase: isEncounterPhase(phase) ? phase : row.fighting ? "running" : "setup",
    runId: row.run_id as string | null,
  };
}

/**
 * Read only the live pairs, never the sheet payload. A claim always starts a new run or instance.
 * `lock` holds the pairs for a locked read; a lock would also read past a read snapshot.
 */
export async function readBindings(db: SqlExecutor, run: ActionRun, lock: boolean): Promise<PcAuthorityFact[]> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT entity_id, bound_instance_id FROM dnd5e.pc_sheets
     WHERE bound_encounter_id = ? AND bound_instance_id IS NOT NULL${lock ? " FOR SHARE" : ""}`,
    [run.encounterId],
  );
  return rows.map(row => ({
    kind: "bound", entityId: row.entity_id, encounterId: run.encounterId, instanceId: row.bound_instance_id,
    bindingGeneration: `${run.runId}:${run.encounterId}:${row.bound_instance_id}`,
  }));
}
