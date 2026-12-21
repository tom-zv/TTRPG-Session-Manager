import { ResultSetHeader, RowDataPacket } from "mysql2";
import { corePool, type SqlExecutor } from "src/db.js";

/**
 * `core.campaign_current_encounters`: at most one row per campaign, naming the encounter its
 * players are shown. Writes take the executor of the transaction that stores the start or reset,
 * so the selection and the encounter state commit together.
 */

async function readCampaign(db: SqlExecutor, campaignId: number, lock: boolean): Promise<{ active: boolean } | null> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT archived_at FROM core.campaigns WHERE id = ?${lock ? " FOR UPDATE" : ""}`, [campaignId],
  );
  return rows[0] ? { active: rows[0].archived_at === null } : null;
}

/** Read both on the caller's snapshot, for a preview of what a write would do. */
export async function readCampaignAndCurrentEncounter(db: SqlExecutor, campaignId: number, lock = false) {
  const campaign = await readCampaign(db, campaignId, lock);
  const selected = campaign?.active ? await readCurrentEncounterId(campaignId, db, lock) : null;
  return { active: campaign?.active === true, selected };
}

/** The shared lock order for writes which can change encounter authority: the campaign before the
 * selection or any encounter/character rows. */
export const lockCampaignAndCurrentEncounter = (db: SqlExecutor, campaignId: number) =>
  readCampaignAndCurrentEncounter(db, campaignId, true);

/** The campaign's current encounter, or null while its players wait. */
async function getCurrentEncounterId(campaignId: number, db: SqlExecutor = corePool): Promise<number | null> {
  return readCurrentEncounterId(campaignId, db, false);
}

/** Read the committed selection and hold it until the command's transaction finishes. */
async function lockCurrentEncounterId(campaignId: number, transaction: SqlExecutor): Promise<number | null> {
  return readCurrentEncounterId(campaignId, transaction, true);
}

async function readCurrentEncounterId(campaignId: number, executor: SqlExecutor, lock: boolean): Promise<number | null> {
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT encounter_id FROM core.campaign_current_encounters WHERE campaign_id = ?${lock ? " FOR UPDATE" : ""}`,
    [campaignId],
  );
  return rows[0] ? (rows[0].encounter_id as number) : null;
}

/**
 * Make an encounter its own campaign's current one, replacing the previous one. The campaign comes
 * from the encounter row, never from the caller. Returns that campaign, or null when it is archived:
 * an archived campaign has no current encounter, and a Start there (a GM board opened before the
 * archive) selects nothing. The campaign row is read FOR SHARE, which orders this against an archive.
 */
async function setCurrentEncounter(executor: SqlExecutor, encounterId: number): Promise<number | null> {
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT e.campaign_id, c.archived_at
     FROM core.encounters e JOIN core.campaigns c ON c.id = e.campaign_id
     WHERE e.id = ? FOR SHARE OF c`,
    [encounterId],
  );
  if (!rows[0]) throw new Error(`Encounter ${encounterId} not found`);
  const campaignId = rows[0].campaign_id as number;
  if (rows[0].archived_at !== null) return null;
  await executor.execute<ResultSetHeader>(
    `INSERT INTO core.campaign_current_encounters (campaign_id, encounter_id) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE encounter_id = VALUES(encounter_id), started_at = CURRENT_TIMESTAMP`,
    [campaignId, encounterId],
  );
  return campaignId;
}

/**
 * Clear the selection only while this encounter is still current: a reset of A after B was started
 * leaves B alone. Returns the campaign that changed, or null when nothing did.
 */
async function clearIfCurrent(executor: SqlExecutor, encounterId: number): Promise<number | null> {
  const [rows] = await executor.execute<RowDataPacket[]>(
    "SELECT campaign_id FROM core.campaign_current_encounters WHERE encounter_id = ? FOR UPDATE",
    [encounterId],
  );
  if (!rows[0]) return null;
  const [result] = await executor.execute<ResultSetHeader>(
    "DELETE FROM core.campaign_current_encounters WHERE encounter_id = ?",
    [encounterId],
  );
  return result.affectedRows > 0 ? (rows[0].campaign_id as number) : null;
}

export default {
  getCurrentEncounterId,
  lockCurrentEncounterId,
  setCurrentEncounter,
  clearIfCurrent,
};
