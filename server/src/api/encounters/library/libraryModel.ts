import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { CompositionDefinition, CompositionMember, EncounterNotes } from "shared/DTO/encounterLibrary.js";
import { ENTITY_SCOPE_JOIN, entityVisibleTo } from "src/api/compendium/entities/entityScopeModel.js";
import type { SqlExecutor } from "src/db.js";

interface CompositionRow extends RowDataPacket {
  id: number;
  revision: number;
  campaign_id: number | null;
  definition: CompositionDefinition;
}

export async function compositions(db: SqlExecutor, campaignId: number | null, id?: number, lock = false) {
  const [rows] = await db.execute<CompositionRow[]>(
    `SELECT id, revision, campaign_id, definition FROM dnd5e.encounter_compositions
     WHERE (campaign_id IS NULL OR campaign_id = ?) ${id === undefined ? "" : "AND id = ?"}
     ORDER BY id ${lock ? "FOR UPDATE" : ""}`,
    id === undefined ? [campaignId] : [campaignId, id],
  );
  return rows;
}

export async function insertComposition(db: SqlExecutor, campaignId: number | null, definition: CompositionDefinition) {
  const [result] = await db.execute<ResultSetHeader>(
    "INSERT INTO dnd5e.encounter_compositions (campaign_id, definition) VALUES (?, ?)",
    [campaignId, JSON.stringify(definition)],
  );
  return result.insertId;
}

export async function updateComposition(db: SqlExecutor, id: number, definition: CompositionDefinition) {
  await db.execute("UPDATE dnd5e.encounter_compositions SET definition = ?, revision = revision + 1 WHERE id = ?",
    [JSON.stringify(definition), id]);
}

export async function deleteComposition(db: SqlExecutor, id: number) {
  await db.execute("DELETE FROM dnd5e.encounter_compositions WHERE id = ?", [id]);
}

// As in prep, enrollment qualifies a PC only in that campaign. Never join the sheet.
export async function memberTemplates(db: SqlExecutor, campaignId: number | null, ids: number[], lock: boolean) {
  const available = entityVisibleTo({ isGm: true, campaignId });
  const [rows] = await db.execute<(RowDataPacket & Pick<CompositionMember, "templateId" | "templateName" | "role">)[]>(
    `SELECT c.id AS templateId, c.name AS templateName, e.role FROM core.entities c
     JOIN dnd5e.entities e ON e.id = c.id
     ${ENTITY_SCOPE_JOIN}
     LEFT JOIN core.campaign_party cp ON cp.campaign_id = cs.id AND cp.entity_id = c.id AND e.role = 'pc'
     WHERE c.id IN (${ids.map(() => "?").join(",")}) AND e.deleted_at IS NULL
       AND (${available} OR cp.entity_id IS NOT NULL)
     ORDER BY c.id ${lock ? "FOR SHARE" : ""}`, [campaignId, ...ids],
  );
  return new Map(rows.map(row => [row.templateId, row]));
}

// Lock the parent even on first save, when no note row exists to serialize writers.
export async function readNotes(db: SqlExecutor, campaignId: number, encounterId: number, lock: boolean) {
  const [rows] = await db.execute<(RowDataPacket & EncounterNotes)[]>(
    `SELECT COALESCE(n.revision, 0) AS revision, COALESCE(n.body, '') AS text
     FROM core.encounters e JOIN core.systems s ON s.id = e.system_id
     LEFT JOIN dnd5e.encounter_notes n ON n.encounter_id = e.id
     WHERE e.id = ? AND e.campaign_id = ? AND s.name = 'dnd5e' ${lock ? "FOR UPDATE" : ""}`,
    [encounterId, campaignId],
  );
  return rows[0] ?? null;
}

export async function writeNotes(db: SqlExecutor, encounterId: number, notes: EncounterNotes) {
  await db.execute(
    `INSERT INTO dnd5e.encounter_notes (encounter_id, revision, body) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE revision = VALUES(revision), body = VALUES(body)`,
    [encounterId, notes.revision, notes.text],
  );
}
