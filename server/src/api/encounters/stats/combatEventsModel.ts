import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { dnd5ePool, type SqlExecutor } from "src/db.js";
import type { PoolConnection } from "mysql2/promise";
import type { CombatEventActor, CombatEventCredit, CombatEventGroup } from "shared/DTO/combatStats.js";
import type { Affiliation } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";

// Every statement names `dnd5e.combat_events` in full, so an executor from a transaction opened on
// another schema's pool (the engine's `withTransaction(corePool, ...)`) writes the same table.

type CombatEventDbType = "damage" | "heal" | "temp_hp" | "downed" | "killed" | "revived" | "death_save";
type CombatEventDbRole = DnD5eEntityDetails["role"];
type CombatEventDbSourceKind = "combatant" | "group" | "environment" | "unknown";
type CombatEventDbDeathSaveOutcome = "success" | "failure";

/** The source columns, written together: a re-attribution replaces all of them. */
export interface CombatEventSourceColumns {
  source_kind: CombatEventDbSourceKind;
  source_instance_id: number | null;
  source_entity_id: number | null;
  source_name: string | null;
  source_role: CombatEventDbRole | null;
  source_side: Affiliation | null;
  source_group: CombatEventGroup | null;
}

/** One event to record. `id`, `is_voided` and `created_at` come from the table. */
export interface InsertCombatEventRow extends CombatEventSourceColumns {
  encounter_id: number;
  campaign_id: number;
  operation_version: number;
  round_num: number;
  turn_index: number;
  event_type: CombatEventDbType;
  target_instance_id: number;
  target_entity_id: number | null;
  target_name: string;
  target_role: CombatEventDbRole;
  target_side: Affiliation | null;
  target_group: CombatEventGroup | null;
  actor: CombatEventActor | null;
  recorded_by_user_id: number | null;
  raw_amount: number;
  effective_amount: number;
  temp_hp_absorbed: number;
  overkill_amount: number;
  caused_down: boolean;
  caused_kill: boolean;
  death_save_outcome: CombatEventDbDeathSaveOutcome | null;
}

export interface CombatEventDbRow extends InsertCombatEventRow {
  id: number;
  corrected_from: CombatEventCredit | null;
  is_voided: boolean;
  created_at: Date;
}

/** A campaign event with the metadata of its encounter, read from the encounter row and snapshot. */
interface CampaignCombatEventDbRow extends CombatEventDbRow {
  encounter_name: string;
  encounter_created_at: Date;
  encounter_phase: "running" | "ended";
  total_rounds: number;
}

/** A GM correction: a new source, a void toggle, or both. */
interface UpdateCombatEventDbPatch {
  source?: CombatEventSourceColumns;
  /** Written with `source`. Null when the credit is the recorded one again. */
  corrected_from?: CombatEventCredit | null;
  is_voided?: boolean;
}

const INSERT_COLUMNS = [
  "encounter_id",
  "campaign_id",
  "operation_version",
  "round_num",
  "turn_index",
  "event_type",
  "target_instance_id",
  "target_entity_id",
  "target_name",
  "target_role",
  "target_side",
  "target_group",
  "source_kind",
  "source_instance_id",
  "source_entity_id",
  "source_name",
  "source_role",
  "source_side",
  "source_group",
  "actor",
  "recorded_by_user_id",
  "raw_amount",
  "effective_amount",
  "temp_hp_absorbed",
  "overkill_amount",
  "caused_down",
  "caused_kill",
  "death_save_outcome",
] as const satisfies readonly (keyof InsertCombatEventRow)[];

const SOURCE_COLUMNS = [
  "source_kind", "source_instance_id", "source_entity_id", "source_name", "source_role", "source_side", "source_group",
] as const satisfies readonly (keyof CombatEventSourceColumns)[];

const SELECT_COLUMNS = ["id", ...INSERT_COLUMNS, "corrected_from", "is_voided", "created_at"]
  .map((column) => `ce.${column}`)
  .join(", ");

const ROUNDS_SQL = "COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(es.snapshot, '$.currentRound')) AS SIGNED), 0)";
const STORED_PHASE_SQL = "JSON_UNQUOTE(JSON_EXTRACT(es.snapshot, '$.phase'))";
/**
 * The phase as `normalizeDnD5eEncounterState` reads it: a snapshot from before phases existed is
 * running when its round counter is above 0, otherwise setup.
 */
const PHASE_SQL = `CASE WHEN ${STORED_PHASE_SQL} IN ('setup', 'running', 'ended') THEN ${STORED_PHASE_SQL}
  WHEN ${ROUNDS_SQL} > 0 THEN 'running' ELSE 'setup' END`;
/** An event counts only while its stored campaign is the one that owns its encounter. */
const OWNED_BY_ENCOUNTER_CAMPAIGN =
  "EXISTS (SELECT 1 FROM core.encounters owner WHERE owner.id = ce.encounter_id AND owner.campaign_id = ce.campaign_id)";

// A reversal suppresses every row of the original operation, including for GM edits.
// Older events without an action still count. A manual void remains a separate choice.
const EFFECTIVE_OPERATION = `NOT EXISTS (
  SELECT 1 FROM dnd5e.encounter_action_runs r
  JOIN dnd5e.encounter_actions a ON a.encounter_id = r.encounter_id AND a.run_id = r.run_id
  WHERE r.encounter_id = ce.encounter_id AND a.operation_version = ce.operation_version AND a.is_effective = 0
)`;

const toDbValue = (value: InsertCombatEventRow[(typeof INSERT_COLUMNS)[number]]) =>
  typeof value === "boolean" ? (value ? 1 : 0) : toJson(value);

const toJson = <T extends string | number>(value: T | object | null) =>
  value !== null && typeof value === "object" ? JSON.stringify(value) : value;

const readJson = (value: unknown) => typeof value === "string" ? JSON.parse(value) as unknown : value;

function toCombatEventRow(row: RowDataPacket): CombatEventDbRow {
  return {
    ...(row as CombatEventDbRow),
    id: Number(row.id),
    target_group: readJson(row.target_group) as CombatEventGroup | null,
    source_group: readJson(row.source_group) as CombatEventGroup | null,
    actor: readJson(row.actor) as CombatEventActor | null,
    corrected_from: readJson(row.corrected_from) as CombatEventCredit | null,
    caused_down: Boolean(row.caused_down),
    caused_kill: Boolean(row.caused_kill),
    is_voided: Boolean(row.is_voided),
  };
}

/** Records events in one statement, in array order; nothing happens for an empty list. */
async function insertEvents(events: InsertCombatEventRow[], executor: SqlExecutor = dnd5ePool): Promise<void> {
  if (events.length === 0) return;
  const rowPlaceholder = `(${INSERT_COLUMNS.map(() => "?").join(", ")})`;
  await executor.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.combat_events (${INSERT_COLUMNS.join(", ")})
     VALUES ${events.map(() => rowPlaceholder).join(", ")}`,
    events.flatMap((event) => INSERT_COLUMNS.map((column) => toDbValue(event[column]))),
  );
}

/** Clears an encounter's log, for a reset back to setup. */
async function deleteByEncounterId(encounterId: number, executor: SqlExecutor = dnd5ePool): Promise<void> {
  await executor.execute<ResultSetHeader>("DELETE FROM dnd5e.combat_events WHERE encounter_id = ?", [encounterId]);
}

/**
 * An encounter's events in recorded order, only those whose stored campaign owns the encounter.
 * Voided events are left out unless asked for.
 */
async function listByEncounterId(
  encounterId: number,
  options: { includeVoided?: boolean } = {},
): Promise<CombatEventDbRow[]> {
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>(
    `SELECT ${SELECT_COLUMNS}
     FROM dnd5e.combat_events ce
     WHERE ce.encounter_id = ? AND ${OWNED_BY_ENCOUNTER_CAMPAIGN}
       AND ${EFFECTIVE_OPERATION}${options.includeVoided ? "" : " AND ce.is_voided = 0"}
     ORDER BY ce.id ASC`,
    [encounterId],
  );
  return rows.map(toCombatEventRow);
}

/** Every event of the encounter for its action history, voided and undone ones included, in recorded order. */
async function listForHistory(encounterId: number, executor: SqlExecutor): Promise<CombatEventDbRow[]> {
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT ${SELECT_COLUMNS} FROM dnd5e.combat_events ce
     WHERE ce.encounter_id = ? AND ${OWNED_BY_ENCOUNTER_CAMPAIGN} ORDER BY ce.id ASC`,
    [encounterId],
  );
  return rows.map(toCombatEventRow);
}

/**
 * A campaign's events from encounters whose stored phase is `ended` (also `running` when asked for).
 * Setup encounters never contribute. Ordered by encounter creation, then recorded order. Voided events
 * are left out unless asked for.
 */
async function listByCampaignId(
  campaignId: number,
  options: { includeRunning?: boolean; includeVoided?: boolean } = {},
  executor: SqlExecutor = dnd5ePool,
): Promise<CampaignCombatEventDbRow[]> {
  const phases = options.includeRunning ? ["ended", "running"] : ["ended"];
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT ${SELECT_COLUMNS},
            e.name AS encounter_name,
            e.created_at AS encounter_created_at,
            ${PHASE_SQL} AS encounter_phase,
            ${ROUNDS_SQL} AS total_rounds
     FROM dnd5e.combat_events ce
     JOIN core.encounters e ON e.id = ce.encounter_id AND e.campaign_id = ce.campaign_id
     JOIN dnd5e.encounter_snapshots es ON es.encounter_id = ce.encounter_id
     WHERE ce.campaign_id = ?
       AND ${EFFECTIVE_OPERATION}${options.includeVoided ? "" : " AND ce.is_voided = 0"}
       AND ${PHASE_SQL} IN (${phases.map(() => "?").join(", ")})
     ORDER BY e.created_at ASC, ce.encounter_id ASC, ce.id ASC`,
    [campaignId, ...phases],
  );
  return rows.map((row) => ({
    ...toCombatEventRow(row),
    encounter_name: row.encounter_name as string,
    encounter_created_at: row.encounter_created_at as Date,
    encounter_phase: row.encounter_phase as CampaignCombatEventDbRow["encounter_phase"],
    total_rounds: Number(row.total_rounds),
  }));
}

/** A campaign encounter counted by its statistics, with or without recorded events. */
interface CampaignStatsEncounterDbRow {
  encounter_id: number;
  encounter_name: string;
  encounter_created_at: Date;
  encounter_phase: "running" | "ended";
  total_rounds: number;
}

/**
 * The campaign's encounters whose stored phase is `ended` (also `running` when asked for), including
 * those without events, in the order `listByCampaignId` uses.
 */
async function listCampaignStatsEncounters(
  campaignId: number,
  options: { includeRunning?: boolean } = {},
  executor: SqlExecutor = dnd5ePool,
): Promise<CampaignStatsEncounterDbRow[]> {
  const phases = options.includeRunning ? ["ended", "running"] : ["ended"];
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT e.id AS encounter_id,
            e.name AS encounter_name,
            e.created_at AS encounter_created_at,
            ${PHASE_SQL} AS encounter_phase,
            ${ROUNDS_SQL} AS total_rounds
     FROM core.encounters e
     JOIN dnd5e.encounter_snapshots es ON es.encounter_id = e.id
     WHERE e.campaign_id = ?
       AND ${PHASE_SQL} IN (${phases.map(() => "?").join(", ")})
     ORDER BY e.created_at ASC, e.id ASC`,
    [campaignId, ...phases],
  );
  return rows.map((row) => ({
    encounter_id: Number(row.encounter_id),
    encounter_name: row.encounter_name as string,
    encounter_created_at: row.encounter_created_at as Date,
    encounter_phase: row.encounter_phase as CampaignStatsEncounterDbRow["encounter_phase"],
    total_rounds: Number(row.total_rounds),
  }));
}

/**
 * Runs reads on one connection that all see the same committed state, so a phase and the events
 * read beside it cannot come from either side of a concurrent reset, restart or correction.
 */
async function withConsistentRead<T>(task: (executor: SqlExecutor) => Promise<T>): Promise<T> {
  const connection: PoolConnection = await dnd5ePool.getConnection();
  try {
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    try {
      return await task(connection);
    } finally {
      await connection.query("COMMIT");
    }
  } finally {
    connection.release();
  }
}

/** The event, only when it belongs to this encounter and its stored campaign owns that encounter. */
async function findByIdInEncounter(
  encounterId: number,
  eventId: number,
  executor: SqlExecutor = dnd5ePool,
): Promise<CombatEventDbRow | null> {
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT ${SELECT_COLUMNS}
     FROM dnd5e.combat_events ce
     WHERE ce.id = ? AND ce.encounter_id = ? AND ${OWNED_BY_ENCOUNTER_CAMPAIGN} AND ${EFFECTIVE_OPERATION}`,
    [eventId, encounterId],
  );
  return rows[0] ? toCombatEventRow(rows[0]) : null;
}

/**
 * Applies a GM correction and returns the updated event, or null when the event is not in this
 * encounter or its stored campaign does not own the encounter (then nothing is written). An empty
 * patch only reads the event.
 */
async function updateEvent(
  encounterId: number,
  eventId: number,
  patch: UpdateCombatEventDbPatch,
  executor: SqlExecutor = dnd5ePool,
): Promise<CombatEventDbRow | null> {
  const assignments: string[] = [];
  const values: (string | number | null)[] = [];
  if (patch.source) {
    const source: CombatEventSourceColumns = patch.source;
    for (const column of SOURCE_COLUMNS) {
      assignments.push(`ce.${column} = ?`);
      values.push(toJson(source[column]));
    }
    assignments.push("ce.corrected_from = ?");
    values.push(toJson(patch.corrected_from ?? null));
  }
  if (patch.is_voided !== undefined) {
    assignments.push("ce.is_voided = ?");
    values.push(patch.is_voided ? 1 : 0);
  }
  if (assignments.length > 0) {
    await executor.execute<ResultSetHeader>(
      `UPDATE dnd5e.combat_events ce SET ${assignments.join(", ")}
       WHERE ce.id = ? AND ce.encounter_id = ? AND ${OWNED_BY_ENCOUNTER_CAMPAIGN} AND ${EFFECTIVE_OPERATION}`,
      [...values, eventId, encounterId],
    );
  }
  return findByIdInEncounter(encounterId, eventId, executor);
}

export default {
  insertEvents,
  deleteByEncounterId,
  listByEncounterId,
  listForHistory,
  listByCampaignId,
  listCampaignStatsEncounters,
  withConsistentRead,
  findByIdInEncounter,
  updateEvent,
};
