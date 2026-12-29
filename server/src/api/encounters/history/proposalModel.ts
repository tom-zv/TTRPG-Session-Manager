import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { ActionProposal } from "shared/DTO/actionProposals.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRun } from "src/services/encounters/dnd5e/history/actionRecord.js";
import { HttpError } from "src/api/HttpErrors.js";

export type StoredProposal = Omit<ActionProposal, "status"> & {
  requesterId: number;
  status: ActionProposal["status"] | "withdrawn" | "applied";
};

const select = `SELECT use_id, requester_id, revision, status, payload
  FROM dnd5e.encounter_action_proposals WHERE encounter_id = ? AND run_id = ?`;

function read(row: RowDataPacket): StoredProposal {
  const data = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
  return { ...data, requesterId: row.requester_id, useId: row.use_id, revision: row.revision, status: row.status };
}

async function open(db: SqlExecutor, run: ActionRun, requesterId?: number) {
  const [rows] = await db.execute<RowDataPacket[]>(
    select + " AND status IN ('pending','returned')" + (requesterId === undefined ? "" : " AND requester_id = ?"),
    requesterId === undefined ? [run.encounterId, run.runId] : [run.encounterId, run.runId, requesterId],
  );
  return rows.map(read);
}

async function find(db: SqlExecutor, run: ActionRun, id: string) {
  const [rows] = await db.execute<RowDataPacket[]>(select + " AND use_id = ?", [run.encounterId, run.runId, id]);
  return rows[0] ? read(rows[0]) : null;
}

/** The campaign lock serializes creation with direct uses. An old revision cannot close a newer one. */
async function save(db: SqlExecutor, run: ActionRun, next: StoredProposal) {
  const { requesterId, useId, revision, status, ...data } = next;
  const key = [run.encounterId, run.runId, useId];
  if (revision === 1) {
    await db.execute(
      `INSERT INTO dnd5e.encounter_action_proposals
       (encounter_id, run_id, use_id, requester_id, revision, status, payload) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [...key, requesterId, revision, status, JSON.stringify(data)],
    );
    return;
  }
  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE dnd5e.encounter_action_proposals SET revision = ?, status = ?, payload = ?
     WHERE encounter_id = ? AND run_id = ? AND use_id = ? AND revision = ? AND requester_id = ?`,
    [revision, status, JSON.stringify(data), ...key, revision - 1, requesterId],
  );
  if (!result.affectedRows) throw new HttpError(409, "This request changed. Check Pending.");
}

export default { open, find, save };
