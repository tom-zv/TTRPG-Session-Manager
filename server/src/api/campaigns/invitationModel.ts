import { ResultSetHeader, RowDataPacket } from "mysql2";
import { corePool, type SqlExecutor } from "src/db.js";
import type { InvitationDB } from "./types.js";

type InvitationRow = InvitationDB & RowDataPacket;

const VALID_DAYS = 7;
// The database's clock decides alone, when one is made as when it is used.
const OPEN = "used_at IS NULL AND expires_at > CURRENT_TIMESTAMP";

async function insert(campaignId: number, codeHash: string, createdBy: number): Promise<InvitationDB> {
  const [result] = await corePool.execute<ResultSetHeader>(
    `INSERT INTO core.invitations (code_hash, campaign_id, created_by, expires_at)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP + INTERVAL ${VALID_DAYS} DAY)`,
    [codeHash, campaignId, createdBy],
  );
  const [rows] = await corePool.execute<InvitationRow[]>(
    "SELECT id, campaign_id, created_at, expires_at FROM core.invitations WHERE id = ?", [result.insertId],
  );
  return rows[0];
}

/** The campaign's invitations that still make an account, newest first. */
async function getOpen(campaignId: number): Promise<InvitationDB[]> {
  const [rows] = await corePool.execute<InvitationRow[]>(
    `SELECT id, campaign_id, created_at, expires_at FROM core.invitations
     WHERE campaign_id = ? AND ${OPEN} ORDER BY id DESC`,
    [campaignId],
  );
  return rows;
}

/** The open invitation with this code in a campaign that is not archived. */
async function findUsable(codeHash: string): Promise<InvitationDB | null> {
  const [rows] = await corePool.execute<InvitationRow[]>(
    `SELECT i.id, i.campaign_id, i.created_at, i.expires_at
     FROM core.invitations i JOIN core.campaigns c ON c.id = i.campaign_id
     WHERE i.code_hash = ? AND ${OPEN} AND c.archived_at IS NULL`,
    [codeHash],
  );
  return rows[0] ?? null;
}

/** Whether the invitation is still open, locked until commit. */
async function lockOpen(db: SqlExecutor, id: number): Promise<boolean> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT id FROM core.invitations WHERE id = ? AND ${OPEN} FOR UPDATE`, [id],
  );
  return rows.length > 0;
}

async function markUsed(db: SqlExecutor, id: number, userId: number): Promise<void> {
  await db.execute(
    "UPDATE core.invitations SET used_at = CURRENT_TIMESTAMP, used_by = ? WHERE id = ?", [userId, id],
  );
}

/** False when the campaign has no such open invitation. */
async function removeOpen(campaignId: number, id: number): Promise<boolean> {
  const [result] = await corePool.execute<ResultSetHeader>(
    `DELETE FROM core.invitations WHERE id = ? AND campaign_id = ? AND ${OPEN}`, [id, campaignId],
  );
  return result.affectedRows > 0;
}

export default { insert, getOpen, findUsable, lockOpen, markUsed, removeOpen };
