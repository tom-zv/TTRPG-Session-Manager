import { dnd5ePool, type SqlExecutor } from "src/db.js";
import { ResultSetHeader, RowDataPacket } from "mysql2";
import type { EncounterSummaryDB } from "../types.js";
import { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { type EncounterPhase, isEncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import type { RosterMember } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { RecordedIdentity } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";

/** Every save normalizes the board, so each member has a side here. */
interface FinalBoard {
  encounterId: number;
  finalIdentities: Record<number, RecordedIdentity>;
  entityStates: RosterMember[];
}

async function createEncounterSnapshot(
  encounterId: number,
  snapshot: DnD5eEncounterState,
  executor: SqlExecutor
): Promise<void> {
  await executor.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.encounter_snapshots 
     (encounter_id, snapshot, snapshot_at) 
     VALUES (?, ?, CURRENT_TIMESTAMP)`,
    [encounterId, JSON.stringify(snapshot)]
  );
}

export async function getSnapshot(
  encounterId: number, executor: SqlExecutor = dnd5ePool
): Promise<DnD5eEncounterState | null> {
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT snapshot
     FROM dnd5e.encounter_snapshots 
     WHERE encounter_id = ?`,
    [encounterId]
  );

  if (!rows[0] || !rows[0].snapshot) {
    return null;
  }

  const snapshot = rows[0].snapshot;
  const parsed = typeof snapshot === 'string' 
    ? JSON.parse(snapshot) 
    : snapshot as DnD5eEncounterState;
  
  if (!parsed.id) parsed.id = encounterId;
  if (!parsed.system) parsed.system = "dnd5e";

  return normalizeDnD5eEncounterState(parsed);
}

/** `snapshot_at` follows the encounter version. Cleanup can also normalize an old saved version. */
async function saveSnapshot(
  encounterId: number,
  snapshot: DnD5eEncounterState,
  executor: SqlExecutor = dnd5ePool
): Promise<void> {
  await executor.execute<ResultSetHeader>(
    `UPDATE dnd5e.encounter_snapshots
     SET snapshot_at = IF(JSON_UNQUOTE(JSON_EXTRACT(snapshot, '$.version')) <=> ?, snapshot_at, CURRENT_TIMESTAMP),
         snapshot = ?
     WHERE encounter_id = ?`,
    [String(snapshot.version), JSON.stringify(normalizeDnD5eEncounterState(snapshot)), encounterId]
  );
}

/** The stored combat phase, or null when the encounter has no snapshot or an old one without a phase. */
async function getPhase(encounterId: number, executor: SqlExecutor = dnd5ePool): Promise<EncounterPhase | null> {
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT JSON_UNQUOTE(JSON_EXTRACT(snapshot, '$.phase')) AS phase
     FROM dnd5e.encounter_snapshots
     WHERE encounter_id = ?`,
    [encounterId]
  );
  const phase: unknown = rows[0]?.phase;
  return isEncounterPhase(phase) ? phase : null;
}

/** Historical encounters without a snapshot still belong in the GM's list. */
async function getCampaignSummaries(campaignId: number, db: SqlExecutor): Promise<EncounterSummaryDB[]> {
  const [rows] = await db.execute<EncounterSummaryDB[] & RowDataPacket[]>(
    `SELECT e.id, s.name AS \`system\`, e.campaign_id, e.name, e.description, e.status, e.location,
        e.difficulty, e.gm_notes, e.created_at, JSON_UNQUOTE(JSON_EXTRACT(es.snapshot, '$.phase')) AS phase,
        (SELECT COALESCE(SUM(ee.copies), 0) FROM core.encounter_entities ee WHERE ee.encounter_id = e.id) AS entity_count
     FROM core.encounters e
     JOIN core.systems s ON s.id = e.system_id
     LEFT JOIN dnd5e.encounter_snapshots es ON es.encounter_id = e.id
     WHERE e.campaign_id = ? AND s.name = 'dnd5e'
     ORDER BY e.created_at DESC, e.id DESC`,
    [campaignId]
  );
  return rows;
}

/** A campaign's encounters whose combat has ended, by the stored phase (never the status label). */
async function getEndedEncounterIds(campaignId: number, db: SqlExecutor): Promise<number[]> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT s.encounter_id
     FROM dnd5e.encounter_snapshots s
     JOIN core.encounters e ON e.id = s.encounter_id
     WHERE e.campaign_id = ? AND JSON_UNQUOTE(JSON_EXTRACT(s.snapshot, '$.phase')) = 'ended'`,
    [campaignId]
  );
  return rows.map((row) => row.encounter_id as number);
}

/** The encounters of the campaigns of member `m`, with the selection. */
const PLAYER_ENCOUNTERS = `core.campaign_members m
  JOIN core.campaigns c ON c.id = m.campaign_id AND c.archived_at IS NULL
  JOIN core.encounters e ON e.campaign_id = c.id
  LEFT JOIN core.campaign_current_encounters cur ON cur.campaign_id = c.id AND cur.encounter_id = e.id`;
/** Of those, the boards they may join, by the rule of assertMayJoin. */
const joinable = (selected: string) => `(${selected} IS NOT NULL OR JSON_UNQUOTE(JSON_EXTRACT(s.snapshot, '$.phase')) = 'ended')`;

/**
 * Which of these templates stand on a board the player may join, the Grave and the reserve included. One left out
 * that the board names would keep the whole board from opening. A fight ended before core.encounter_entities
 * existed has no rows there until it is next loaded, so its state is read instead. States are large: the hints
 * keep the read to fights that hold an asked template or have no rows.
 */
async function listJoinableTemplateIds(userId: number, templateIds: readonly number[]): Promise<number[]> {
  if (!templateIds.length) return [];
  const [rows] = await dnd5ePool.query<RowDataPacket[]>(
    `SELECT /*+ NO_MERGE(holding) JOIN_ORDER(holding, s) */ holding.entity_id AS id
     FROM (SELECT ee.entity_id, e.id AS encounter_id, cur.encounter_id AS selected
       FROM ${PLAYER_ENCOUNTERS} JOIN core.encounter_entities ee ON ee.encounter_id = e.id
       WHERE m.user_id = ? AND ee.entity_id IN (?)) holding
     JOIN dnd5e.encounter_snapshots s ON s.encounter_id = holding.encounter_id
     WHERE ${joinable("holding.selected")}
     UNION
     SELECT /*+ NO_MERGE(bare) JOIN_ORDER(bare, s, member) */ member.template_id AS id
     FROM (SELECT e.id AS encounter_id, cur.encounter_id AS selected
       FROM ${PLAYER_ENCOUNTERS}
       WHERE m.user_id = ? AND NOT EXISTS (SELECT 1 FROM core.encounter_entities ee WHERE ee.encounter_id = e.id)) bare
     JOIN dnd5e.encounter_snapshots s ON s.encounter_id = bare.encounter_id
     JOIN JSON_TABLE(s.snapshot, '$.entityStates[*]' COLUMNS (template_id INT PATH '$.templateId')) member
     WHERE member.template_id IN (?) AND ${joinable("bare.selected")}`,
    [userId, templateIds, userId, templateIds]
  );
  return rows.map((row) => row.id as number);
}

/** Who stood where when each of these fights ended. Leaves out one still open, or ended before End kept identities. */
async function listFinalBoards(encounterIds: readonly number[], db: SqlExecutor): Promise<FinalBoard[]> {
  if (!encounterIds.length) return [];
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT encounter_id, JSON_EXTRACT(snapshot, '$.finalIdentities') AS identities, JSON_EXTRACT(snapshot, '$.entityStates') AS members
     FROM dnd5e.encounter_snapshots
     WHERE encounter_id IN (${encounterIds.map(() => "?").join(", ")}) AND JSON_UNQUOTE(JSON_EXTRACT(snapshot, '$.phase')) = 'ended'
       AND JSON_EXTRACT(snapshot, '$.finalIdentities') IS NOT NULL`,
    [...encounterIds]
  );
  const parse = (value: unknown) => typeof value === "string" ? JSON.parse(value) as unknown : value;
  return rows.map((row) => ({
    encounterId: row.encounter_id as number,
    finalIdentities: parse(row.identities) as FinalBoard["finalIdentities"],
    entityStates: parse(row.members) as FinalBoard["entityStates"],
  }));
}

export default {
  listFinalBoards,
  createEncounterSnapshot,
  getSnapshot,
  saveSnapshot,
  getPhase,
  getCampaignSummaries,
  getEndedEncounterIds,
  listJoinableTemplateIds,
};
