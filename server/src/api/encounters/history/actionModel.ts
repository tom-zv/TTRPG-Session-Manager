import { randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { SqlExecutor } from "src/db.js";
import { ENTITY_SCOPE_JOIN, entityVisibleTo } from "src/api/compendium/entities/entityScopeModel.js";
import type {
  ActionRecord, ActionRun, NewAction,
} from "src/services/encounters/dnd5e/history/actionRecord.js";

async function currentRun(encounterId: number, db: SqlExecutor): Promise<ActionRun | null> {
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT run_id FROM dnd5e.encounter_action_runs WHERE encounter_id = ?",
    [encounterId],
  );
  return rows[0] ? { encounterId, runId: rows[0].run_id } : null;
}

/** A legacy fight can begin recording mid-run. Only an actual Start gives us a lower bound. */
async function currentStartVersion(encounterId: number, db: SqlExecutor): Promise<number | null> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT a.operation_version, JSON_UNQUOTE(JSON_EXTRACT(a.payload, '$.kind')) AS kind
     FROM dnd5e.encounter_action_runs r
     JOIN dnd5e.encounter_actions a USING (encounter_id, run_id)
     WHERE r.encounter_id = ?
     ORDER BY a.operation_version LIMIT 1`,
    [encounterId],
  );
  return rows[0]?.kind === "startCombat" ? rows[0].operation_version : null;
}

export interface RunCompletion extends ActionRun {
  /** As recorded with the End action; null when this run has none. */
  endedAt: string | null;
}

/** Each encounter's current run and its End. One request can hold several events (a Start and an
 * End, say), so `kind` does not identify an End. Older records can also continue after it. */
async function listCompletions(encounterIds: number[], db: SqlExecutor): Promise<RunCompletion[]> {
  if (!encounterIds.length) return [];
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT r.encounter_id, r.run_id,
            (SELECT JSON_UNQUOTE(JSON_EXTRACT(a.payload, '$.createdAt'))
             FROM dnd5e.encounter_actions a
             WHERE a.encounter_id = r.encounter_id AND a.run_id = r.run_id
               AND JSON_CONTAINS(a.payload, '{"type":"endCombat"}', '$.appliedEvents')
             ORDER BY a.operation_version DESC LIMIT 1) AS ended_at
     FROM dnd5e.encounter_action_runs r
     WHERE r.encounter_id IN (${encounterIds.map(() => "?").join(", ")})`,
    encounterIds,
  );
  return rows.map(row => ({ encounterId: row.encounter_id, runId: row.run_id, endedAt: readIsoTime(row.ended_at) }));
}

/** Only the exact format the engine writes, so a damaged value reads as unknown. */
function readIsoTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const time = new Date(value);
  return !Number.isNaN(time.getTime()) && time.toISOString() === value ? value : null;
}

async function createRun(encounterId: number, transaction: SqlExecutor): Promise<ActionRun> {
  const runId = randomUUID();
  await transaction.execute(
    "INSERT INTO dnd5e.encounter_action_runs (encounter_id, run_id) VALUES (?, ?)",
    [encounterId, runId],
  );
  return { encounterId, runId };
}

/** Called under the encounter queue on Start or the first recorded action of a legacy fight. */
async function ensureRun(encounterId: number, transaction: SqlExecutor): Promise<ActionRun> {
  return await currentRun(encounterId, transaction) ?? createRun(encounterId, transaction);
}

async function resetRun(encounterId: number, transaction: SqlExecutor): Promise<ActionRun> {
  await transaction.execute("DELETE FROM dnd5e.encounter_action_runs WHERE encounter_id = ?", [encounterId]);
  return createRun(encounterId, transaction);
}

/** The caller must roll back the snapshot transaction on any failure, including a stale target. */
async function append(action: NewAction, transaction: SqlExecutor): Promise<void> {
  const { encounterId, runId, version, operationId, actorUserId, ...payload } = action;
  // Gaps are legal (e.g. legacy saves), but a late append must never change a page already read.
  const [advance] = await transaction.execute<ResultSetHeader>(
    `UPDATE dnd5e.encounter_action_runs SET latest_version = ?
     WHERE encounter_id = ? AND run_id = ? AND latest_version < ?`,
    [version, encounterId, runId, version],
  );
  if (!advance.affectedRows) throw new Error("Stale encounter action run or version");

  await transaction.execute(
    `INSERT INTO dnd5e.encounter_actions
       (encounter_id, run_id, operation_version, operation_id, actor_user_id, payload)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [encounterId, runId, version, operationId, actorUserId, JSON.stringify(payload)],
  );

  if (!action.reversal) return;
  const { kind, targets } = action.reversal;
  if (!targets.length) throw new Error("Missing reversal targets");
  const effective = kind === "redo";
  for (const target of targets) {
    const [change] = await transaction.execute<ResultSetHeader>(
      `UPDATE dnd5e.encounter_actions SET is_effective = ?, last_reversal_id = ?
       WHERE encounter_id = ? AND run_id = ? AND operation_id = ? AND operation_version < ?
         AND is_effective = ? AND last_reversal_id <=> ?`,
      [effective, operationId, encounterId, runId, target.operationId, version,
        !effective, target.expectedLastReversalId],
    );
    if (!change.affectedRows) throw new Error("Stale encounter action reversal target");
  }
}

function toRecord(row: RowDataPacket): ActionRecord {
  const payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
  if (payload.schemaVersion !== 1) throw new Error("Unsupported encounter action schema");
  return {
    ...payload,
    encounterId: row.encounter_id,
    runId: row.run_id,
    version: row.operation_version,
    operationId: row.operation_id,
    actorUserId: row.actor_user_id,
    isEffective: Boolean(row.is_effective),
    lastReversalId: row.last_reversal_id,
  };
}

const SELECT_RUN = `SELECT encounter_id, run_id, operation_version, operation_id, actor_user_id,
                           payload, is_effective, last_reversal_id
                    FROM dnd5e.encounter_actions WHERE encounter_id = ? AND run_id = ?`;

async function findAction(run: ActionRun, operationId: string, db: SqlExecutor): Promise<ActionRecord | null> {
  const [rows] = await db.execute<RowDataPacket[]>(`${SELECT_RUN} AND operation_id = ?`,
    [run.encounterId, run.runId, operationId]);
  return rows[0] ? toRecord(rows[0]) : null;
}

/** Serialized with append by the campaign row lock. Keep operation IDs server-generated. */
async function findUse(run: ActionRun, useId: string, db: SqlExecutor): Promise<ActionRecord | null> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `${SELECT_RUN} AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.actionUse.request.useId')) = ?`,
    [run.encounterId, run.runId, useId],
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

export interface ActionCursor extends ActionRun {
  beforeVersion?: number;
}

/** Newest first. Keep the original run ID when requesting older pages, even across Reset. */
async function listPage(cursor: ActionCursor, limit: number, db: SqlExecutor): Promise<ActionRecord[]> {
  const { encounterId, runId, beforeVersion } = cursor;
  const [rows] = await db.execute<RowDataPacket[]>(
    `${SELECT_RUN}${beforeVersion === undefined ? "" : " AND operation_version < ?"}
     ORDER BY operation_version DESC LIMIT ?`,
    beforeVersion === undefined ? [encounterId, runId, limit] : [encounterId, runId, beforeVersion, limit],
  );
  return rows.map(toRecord);
}

/** Full chronological suffix for dependency checks, including prior reversals. */
async function listAfter(run: ActionRun, version: number, db: SqlExecutor): Promise<ActionRecord[]> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `${SELECT_RUN} AND operation_version > ? ORDER BY operation_version ASC`,
    [run.encounterId, run.runId, version],
  );
  return rows.map(toRecord);
}

/** Removed templates may have been deleted or taken out of this campaign since the action.
 * The caller already holds the template locks. Hidden templates are valid board members. */
async function canRestoreTemplates(
  campaignId: number, ids: ReadonlySet<number>, db: SqlExecutor, { allowPartyPcs = false } = {},
) {
  if (!ids.size) return true;
  // Only roster requests may use enrollment independently of the Compendium listing.
  const party = allowPartyPcs ? `OR (e.role = 'pc' AND EXISTS (
         SELECT 1 FROM core.campaign_party p WHERE p.campaign_id = cs.id AND p.entity_id = c.id
       ))` : "";
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT c.id FROM core.entities c JOIN dnd5e.entities e ON e.id = c.id
     ${ENTITY_SCOPE_JOIN}
     WHERE c.id IN (${[...ids].map(() => "?").join(", ")}) AND e.deleted_at IS NULL
       AND (${entityVisibleTo({ campaignId, isGm: true })} ${party})`,
    [campaignId, ...ids],
  );
  return rows.length === ids.size;
}

export default { currentRun, currentStartVersion, listCompletions, ensureRun, resetRun, append, findAction, findUse, listPage, listAfter, canRestoreTemplates };
