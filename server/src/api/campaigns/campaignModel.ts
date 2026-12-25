import { ResultSetHeader, RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import { corePool, type SqlExecutor } from "src/db.js";
import { readJsonObjectColumn } from "src/utils/jsonColumn.js";
import { CampaignDB, CampaignMemberDB, CampaignPartyMemberDB, CampaignUpdateDB } from "./types.js";

type CampaignRow = CampaignDB & RowDataPacket;
type MemberRow = CampaignMemberDB & RowDataPacket;
type PartyRow = CampaignPartyMemberDB & RowDataPacket;

const CAMPAIGN_COLUMNS = "c.id, c.name, c.description, c.drive_url, c.archived_at, c.created_by, c.created_at";

export async function insertCampaign(name: string, description: string | null, driveUrl: string | null, createdBy: number): Promise<number> {
  const [result] = await corePool.execute<ResultSetHeader>(
    "INSERT INTO core.campaigns (name, description, drive_url, created_by) VALUES (?, ?, ?, ?)",
    [name, description, driveUrl, createdBy],
  );
  return result.insertId;
}

export async function getCampaignById(id: number): Promise<CampaignDB | null> {
  const [rows] = await corePool.execute<CampaignRow[]>(
    `SELECT ${CAMPAIGN_COLUMNS},
       (SELECT COUNT(*) FROM core.campaign_members m WHERE m.campaign_id = c.id) AS member_count
     FROM core.campaigns c WHERE c.id = ?`,
    [id],
  );
  return rows[0] ?? null;
}

/** Lock the parent on edits, including the first write when there is no settings row yet. */
export async function getAutomation(db: SqlExecutor, campaignId: number, forUpdate = false) {
  const [rows] = await db.execute<(RowDataPacket & {
    archived_at: Date | null; revision: number | null; automation: unknown;
  })[]>(
    `SELECT c.archived_at, a.revision, a.automation
     FROM core.campaigns c LEFT JOIN dnd5e.encounter_automation a ON a.campaign_id = c.id
     WHERE c.id = ?${forUpdate ? " FOR UPDATE" : ""}`,
    [campaignId],
  );
  const row = rows[0];
  return row ? {
    archived: row.archived_at !== null,
    revision: row.revision ?? 0,
    automation: readJsonObjectColumn(row.automation),
  } : null;
}

export async function saveAutomation(db: SqlExecutor, campaignId: number, revision: number, automation: Record<string, unknown>) {
  const json = JSON.stringify(automation);
  await db.execute(
    `INSERT INTO dnd5e.encounter_automation (campaign_id, revision, automation) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE revision = ?, automation = ?`,
    [campaignId, revision, json, revision, json],
  );
}

/** Every campaign with its roster size, archived ones included, by name. */
export async function getAllCampaigns(): Promise<CampaignDB[]> {
  const [rows] = await corePool.execute<CampaignRow[]>(
    `SELECT ${CAMPAIGN_COLUMNS},
       (SELECT COUNT(*) FROM core.campaign_members m WHERE m.campaign_id = c.id) AS member_count
     FROM core.campaigns c ORDER BY c.name, c.id`,
  );
  return rows;
}

/** The active campaigns a user is a member of, by name. */
export async function getCampaignsForMember(userId: number): Promise<CampaignDB[]> {
  const [rows] = await corePool.execute<CampaignRow[]>(
    `SELECT ${CAMPAIGN_COLUMNS}
     FROM core.campaigns c
     JOIN core.campaign_members m ON m.campaign_id = c.id
     WHERE m.user_id = ? AND c.archived_at IS NULL
     ORDER BY c.name, c.id`,
    [userId],
  );
  return rows;
}

/** The active campaigns a player is not a member of yet, by name: what they can join. */
export async function getCampaignsNotJoinedBy(userId: number): Promise<CampaignDB[]> {
  const [rows] = await corePool.execute<CampaignRow[]>(
    `SELECT ${CAMPAIGN_COLUMNS}
     FROM core.campaigns c
     WHERE c.archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM core.campaign_members m WHERE m.campaign_id = c.id AND m.user_id = ?)
     ORDER BY c.name, c.id`,
    [userId],
  );
  return rows;
}

/** A member of a campaign that is not archived. */
export async function isActiveMember(campaignId: number, userId: number): Promise<boolean> {
  const [rows] = await corePool.execute<RowDataPacket[]>(
    `SELECT 1 FROM core.campaign_members m
     JOIN core.campaigns c ON c.id = m.campaign_id
     WHERE m.campaign_id = ? AND m.user_id = ? AND c.archived_at IS NULL`,
    [campaignId, userId],
  );
  return rows.length > 0;
}

/** False when the campaign does not exist. */
export async function updateCampaign(id: number, data: CampaignUpdateDB): Promise<boolean> {
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  if (data.name !== undefined) { fields.push("name = ?"); values.push(data.name); }
  if (data.description !== undefined) { fields.push("description = ?"); values.push(data.description); }
  if (data.drive_url !== undefined) { fields.push("drive_url = ?"); values.push(data.drive_url); }
  if (fields.length === 0) return (await getCampaignById(id)) !== null;
  const [result] = await corePool.execute<ResultSetHeader>(
    `UPDATE core.campaigns SET ${fields.join(", ")} WHERE id = ?`,
    [...values, id],
  );
  return result.affectedRows > 0;
}

/** Archive the campaign and clear its selection in the caller's transaction. */
export async function archiveCampaign(id: number, db: SqlExecutor): Promise<boolean> {
  const [result] = await db.execute<ResultSetHeader>(
    "UPDATE core.campaigns SET archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP) WHERE id = ?",
    [id],
  );
  if (result.affectedRows === 0) return false;
  await db.execute<ResultSetHeader>("DELETE FROM core.campaign_current_encounters WHERE campaign_id = ?", [id]);
  return true;
}

/** False when the campaign does not exist. Its current encounter stays empty until the next Start. */
export async function restoreCampaign(id: number): Promise<boolean> {
  const [result] = await corePool.execute<ResultSetHeader>(
    "UPDATE core.campaigns SET archived_at = NULL WHERE id = ?",
    [id],
  );
  return result.affectedRows > 0;
}

export async function getMembers(campaignId: number): Promise<CampaignMemberDB[]> {
  const [rows] = await corePool.execute<MemberRow[]>(
    `SELECT m.campaign_id, m.user_id, u.username, m.added_at
     FROM core.campaign_members m
     JOIN core.users u ON u.id = m.user_id
     WHERE m.campaign_id = ?
     ORDER BY u.username`,
    [campaignId],
  );
  return rows;
}

/** Adding an existing member changes nothing. */
export async function addMember(campaignId: number, userId: number, db: SqlExecutor = corePool): Promise<void> {
  await db.execute<ResultSetHeader>(
    `INSERT INTO core.campaign_members (campaign_id, user_id) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE added_at = added_at`,
    [campaignId, userId],
  );
}

/** False when there was no such membership. */
export async function removeMember(campaignId: number, userId: number): Promise<boolean> {
  const [result] = await corePool.execute<ResultSetHeader>(
    "DELETE FROM core.campaign_members WHERE campaign_id = ? AND user_id = ?",
    [campaignId, userId],
  );
  return result.affectedRows > 0;
}

/**
 * The campaign's party: its player characters by name, each with the accounts that run it and
 * whether they are on the roster. The party is a DnD5e notion (role 'pc'), the only system with
 * entities; a row whose entity is no longer a PC is left out.
 */
export async function getParty(campaignId: number): Promise<CampaignPartyMemberDB[]> {
  const [rows] = await corePool.execute<PartyRow[]>(
    `SELECT p.entity_id, c.name,
       (SELECT JSON_ARRAYAGG(JSON_OBJECT(
          'userId', u.id,
          'username', u.username,
          'member', EXISTS (SELECT 1 FROM core.campaign_members m WHERE m.campaign_id = p.campaign_id AND m.user_id = u.id)))
        FROM core.user_entities ue JOIN core.users u ON u.id = ue.user_id
        WHERE ue.entity_id = p.entity_id) AS controllers
     FROM core.campaign_party p
     JOIN core.entities c ON c.id = p.entity_id
     JOIN dnd5e.entities e ON e.id = p.entity_id
     WHERE p.campaign_id = ? AND e.role = 'pc'
     ORDER BY c.name, c.id`,
    [campaignId],
  );
  return rows;
}

/** The entity's role, or null when there is no such entity. */
export async function getEntityRole(entityId: number): Promise<string | null> {
  const [rows] = await corePool.execute<RowDataPacket[]>(
    "SELECT e.role FROM core.entities c JOIN dnd5e.entities e ON e.id = c.id WHERE c.id = ?",
    [entityId],
  );
  return rows[0] ? String(rows[0].role) : null;
}

/** Whether the user belongs to the campaign, holding a shared lock on the membership row until commit. */
export async function lockCampaignMembership(db: SqlExecutor, campaignId: number, userId: number): Promise<boolean> {
  const [members] = await db.execute<RowDataPacket[]>(
    "SELECT user_id FROM core.campaign_members WHERE campaign_id = ? AND user_id = ? FOR SHARE",
    [campaignId, userId],
  );
  return members.length > 0;
}

/** Resolve the party from the encounter's stored campaign. */
export async function getEncounterPartyIds(encounterId: number, db: SqlExecutor = corePool): Promise<number[]> {
  const [rows] = await db.execute<(RowDataPacket & { entity_id: number })[]>(
    `SELECT p.entity_id
     FROM core.encounters e
     JOIN core.campaign_party p ON p.campaign_id = e.campaign_id
     JOIN core.entities c ON c.id = p.entity_id
     WHERE e.id = ?
     ORDER BY c.name, c.id`,
    [encounterId],
  );
  return rows.map(row => row.entity_id);
}

/** Adding a character already in the party changes nothing. */
export async function addPartyMember(campaignId: number, entityId: number): Promise<void> {
  await corePool.execute<ResultSetHeader>(
    `INSERT INTO core.campaign_party (campaign_id, entity_id) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE added_at = added_at`,
    [campaignId, entityId],
  );
}

/** False when the character was not in the party. */
export async function removePartyMember(campaignId: number, entityId: number): Promise<boolean> {
  const [result] = await corePool.execute<ResultSetHeader>(
    "DELETE FROM core.campaign_party WHERE campaign_id = ? AND entity_id = ?",
    [campaignId, entityId],
  );
  return result.affectedRows > 0;
}

export default {
  getAutomation,
  saveAutomation,
  insertCampaign,
  getCampaignById,
  getAllCampaigns,
  getCampaignsForMember,
  getCampaignsNotJoinedBy,
  isActiveMember,
  updateCampaign,
  archiveCampaign,
  restoreCampaign,
  getMembers,
  addMember,
  removeMember,
  getParty,
  getEntityRole,
  addPartyMember,
  removePartyMember,
};

/** The listed campaigns that exist, share-locked so none is removed while the list is written. */
export async function findCampaigns(db: PoolConnection, ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const [rows] = await db.query<RowDataPacket[]>("SELECT id FROM core.campaigns WHERE id IN (?) FOR SHARE", [ids]);
  return rows.map(row => row.id as number);
}

/** Share-locks the campaign row, if it exists, until commit. */
export async function lockCampaign(db: SqlExecutor, campaignId: number): Promise<void> {
  await db.execute("SELECT id FROM core.campaigns WHERE id = ? FOR SHARE", [campaignId]);
}

/** Whether the campaign is active, share-locked until commit, which orders the caller against an archive. */
export async function lockActiveCampaign(db: SqlExecutor, campaignId: number): Promise<boolean> {
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT archived_at FROM core.campaigns WHERE id = ? FOR SHARE", [campaignId],
  );
  return rows[0]?.archived_at === null;
}

/** The listed campaigns that exist, share-locked in id order until commit. */
export async function lockCampaignsInIdOrder(db: SqlExecutor, ids: number[]): Promise<number[]> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT id FROM core.campaigns WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id FOR SHARE`, ids,
  );
  return rows.map(row => Number(row.id));
}
