import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { SqlExecutor } from "src/db.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { PcBuild, PcItemRules, PcPlayState, PcPoolId } from "shared/DTO/pcSheets/types.js";
import type { PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcCatalogChoice, PcCatalogKind } from "shared/DTO/pcCatalog/types.js";
import { itemRecharge, OPTIONAL_ITEM_ATTUNEMENT } from "shared/domain/dnd5e/item.js";
import { PC_LIMITS, pcPoolSpent } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { pcCatalogOptionVisibility } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";

// ─── PC sheet storage (dnd5e.pc_sheets) ───────────────────────────────────────
// One row per player character, keyed by its entity. No row, or a NULL section, reads as that
// section's defaults at revision 0; reading never creates a row. Writers run inside the caller's
// transaction after locking, in order: core.entities (template saves), the dnd5e.entities row
// FOR UPDATE, then this row (lockPcSheetRow), then catalog rows FOR SHARE. Several characters:
// ascending entity ID. Every writer below takes the revision to store, which the caller derived
// from the locked row, so a stale writer can never advance a counter it did not check.

/** The running encounter instance that owns a character's live vitals. */
export interface PcSheetBinding {
  encounterId: number;
  instanceId: number;
}

/**
 * The play revision at which each pool's spent count last changed. Kept in the play document but never part of `play`, so
 * no reader or client gets it. A pool without one has not changed since stamps exist.
 */
export type PcPoolStamps = Partial<Record<PcPoolId, number>>;

/** Sources of the out-of-combat temporary HP while a different balance is authoritative. Server only. */
interface DruidReset {
  symbiosisOnReset?: PcDruidPlay["symbiosis"];
  sporeClocksOnReset?: PcDruidPlay["clocks"];
  guardianOnReset?: number;
}

/** A pc_sheets row as stored, or its defaults when there is none. */
export interface PcSheetRow extends DruidReset {
  build: PcBuild | null;
  play: PcPlayState | null;
  spentAt: PcPoolStamps;
  buildRevision: number;
  playRevision: number;
  /** Advances only when carried vitals (HP, temporary HP, exhaustion, lasting conditions) change. */
  carryRevision: number;
  binding: PcSheetBinding | null;
  authorityInitializedAt: Date | null;
}

const EMPTY_ROW: PcSheetRow = {
  build: null, play: null, spentAt: {}, buildRevision: 0, playRevision: 0, carryRevision: 0, binding: null, authorityInitializedAt: null,
};

function readJsonColumn<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  return (typeof value === "string" ? JSON.parse(value) : value) as T;
}

function readPlay(value: unknown): Pick<PcSheetRow, "play" | "spentAt"> & DruidReset {
  const stored = readJsonColumn<PcPlayState & DruidReset & { spentAt?: PcPoolStamps }>(value);
  if (!stored) return { play: null, spentAt: {} };
  const { spentAt = {}, symbiosisOnReset, sporeClocksOnReset, guardianOnReset, ...play } = stored;
  return { play, spentAt, ...(symbiosisOnReset && { symbiosisOnReset }), ...(sporeClocksOnReset && { sporeClocksOnReset }),
    ...(guardianOnReset && { guardianOnReset }) };
}

function readBinding(row: RowDataPacket): Pick<PcSheetRow, "binding" | "authorityInitializedAt"> {
  return {
    binding: row.bound_encounter_id === null || row.bound_instance_id === null
      ? null
      : { encounterId: Number(row.bound_encounter_id), instanceId: Number(row.bound_instance_id) },
    authorityInitializedAt: (row.authority_initialized_at as Date | null) ?? null,
  };
}

/**
 * The character's sheet row on the caller's connection, or its defaults. `lock` takes it FOR UPDATE
 * (after the dnd5e.entities row, see above); an absent row is then covered by that entity lock.
 */
export async function readPcSheetRow(db: SqlExecutor, entityId: number, lock = false): Promise<PcSheetRow> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT build, build_revision, play, play_revision, carry_revision, authority_initialized_at,
            bound_encounter_id, bound_instance_id
     FROM dnd5e.pc_sheets WHERE entity_id = ?${lock ? " FOR UPDATE" : ""}`,
    [entityId]
  );
  const row = rows[0];
  if (!row) return { ...EMPTY_ROW };
  return {
    build: readJsonColumn<PcBuild>(row.build),
    ...readPlay(row.play),
    buildRevision: Number(row.build_revision),
    playRevision: Number(row.play_revision),
    carryRevision: Number(row.carry_revision),
    ...readBinding(row),
  };
}

/** The stored builds of several characters, by entity ID. One without a build has no key. Takes no locks. */
export async function readPcBuilds(db: SqlExecutor, entityIds: readonly number[]): Promise<Map<number, PcBuild>> {
  if (entityIds.length === 0) return new Map();
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT entity_id, build FROM dnd5e.pc_sheets WHERE build IS NOT NULL AND entity_id IN (${entityIds.map(() => "?").join(", ")})`, [...entityIds]
  );
  return new Map(rows.flatMap(row => {
    const build = readJsonColumn<PcBuild>(row.build);
    return build ? [[row.entity_id as number, build] as const] : [];
  }));
}

/** Current sheet documents for all authorized targets in the caller's snapshot or locked transaction. */
export async function readPcCombatSheets(
  db: SqlExecutor, ids: readonly number[],
): Promise<Map<number, Pick<PcSheetRow, "build" | "play" | "binding" | "authorityInitializedAt">>> {
  if (!ids.length) return new Map();
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT entity_id, build, play, bound_encounter_id, bound_instance_id, authority_initialized_at
     FROM dnd5e.pc_sheets WHERE entity_id IN (${ids.map(() => "?").join(", ")})`, [...ids],
  );
  return new Map(rows.map(row => [row.entity_id as number, {
    build: readJsonColumn<PcBuild>(row.build), play: readPlay(row.play).play, ...readBinding(row),
  }]));
}

/** readPcSheetRow FOR UPDATE: call after locking the character's dnd5e.entities row. */
export const lockPcSheetRow = (connection: SqlExecutor, entityId: number): Promise<PcSheetRow> =>
  readPcSheetRow(connection, entityId, true);

/** Store the build document under `revision` (the locked revision plus one). */
export async function storePcBuild(connection: PoolConnection, entityId: number, build: PcBuild, revision: number): Promise<void> {
  await connection.execute(
    `INSERT INTO dnd5e.pc_sheets (entity_id, build, build_revision) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE build = VALUES(build), build_revision = VALUES(build_revision)`,
    [entityId, JSON.stringify(build), revision]
  );
}

/**
 * Store the play revision and, when given, the play document and carry revision. A null `play`
 * keeps the stored document (a change to current HP alone still advances the play revision).
 * The one place where play is stored, so the one that stamps every pool whose count changes. `restored` puts back the
 * stamps of the pools an undo or redo returned to a recorded count; null is a pool that had none.
 */
export async function storePcPlay(
  connection: SqlExecutor,
  entityId: number,
  play: PcPlayState | null,
  revisions: { play: number; carry: number } & { [K in keyof DruidReset]?: DruidReset[K] | null },
  restored?: ReadonlyMap<PcPoolId, number | null>,
): Promise<void> {
  let document: string | null = null;
  if (play !== null) {
    const [rows] = await connection.execute<RowDataPacket[]>("SELECT play FROM dnd5e.pc_sheets WHERE entity_id = ? FOR UPDATE", [entityId]);
    const before = readPlay(rows[0]?.play);
    const spentAt = { ...before.spentAt };
    const was = before.play?.spent ?? {};
    for (const id of new Set([...Object.keys(was), ...Object.keys(play.spent)] as PcPoolId[])) {
      if (pcPoolSpent(was, id) !== pcPoolSpent(play.spent, id)) spentAt[id] = revisions.play;
    }
    for (const [id, stamp] of restored ?? []) {
      if (stamp === null) delete spentAt[id];
      else spentAt[id] = stamp;
    }
    // Unrelated sheet commands and history reversals keep the precombat source until release.
    const symbiosisOnReset = revisions.symbiosisOnReset === undefined ? before.symbiosisOnReset : revisions.symbiosisOnReset;
    const sporeClocksOnReset = revisions.sporeClocksOnReset === undefined ? before.sporeClocksOnReset : revisions.sporeClocksOnReset;
    const guardianOnReset = revisions.guardianOnReset === undefined ? before.guardianOnReset : revisions.guardianOnReset;
    document = JSON.stringify({ ...play, ...(Object.keys(spentAt).length && { spentAt }),
      ...(symbiosisOnReset && { symbiosisOnReset }), ...(sporeClocksOnReset && { sporeClocksOnReset }),
      ...(guardianOnReset && { guardianOnReset }) });
  }
  await connection.execute(
    `INSERT INTO dnd5e.pc_sheets (entity_id, play, play_revision, carry_revision) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE play = COALESCE(VALUES(play), play), play_revision = VALUES(play_revision),
       carry_revision = VALUES(carry_revision)`,
    [entityId, document, revisions.play, revisions.carry]
  );
}

/**
 * Step 07: bind (or, with null, release) the live-vitals owner under `playRevision`. `initialized`
 * records the one-time recovery marker, which a release keeps.
 */
export async function storePcBinding(
  connection: SqlExecutor,
  entityId: number,
  binding: PcSheetBinding | null,
  playRevision: number,
  options: { initialized?: boolean } = {}
): Promise<void> {
  await connection.execute(
    `INSERT INTO dnd5e.pc_sheets (entity_id, bound_encounter_id, bound_instance_id, play_revision, authority_initialized_at)
     VALUES (?, ?, ?, ?, IF(?, CURRENT_TIMESTAMP, NULL))
     ON DUPLICATE KEY UPDATE bound_encounter_id = VALUES(bound_encounter_id), bound_instance_id = VALUES(bound_instance_id),
       play_revision = VALUES(play_revision),
       authority_initialized_at = COALESCE(authority_initialized_at, VALUES(authority_initialized_at))`,
    [entityId, binding?.encounterId ?? null, binding?.instanceId ?? null, playRevision, options.initialized === true]
  );
}

/** Current HP outside combat on the locked entity row; null means full. */
export async function storePcCurrentHp(connection: SqlExecutor, entityId: number, currentHp: number | null): Promise<void> {
  await connection.execute("UPDATE dnd5e.entities SET current_hp = ? WHERE id = ?", [currentHp, entityId]);
}

/** The stored current HP of a character (null: full), read on the caller's connection. */
export async function readPcCurrentHp(db: SqlExecutor, entityId: number): Promise<number | null> {
  const [rows] = await db.execute<RowDataPacket[]>("SELECT current_hp FROM dnd5e.entities WHERE id = ?", [entityId]);
  const value: unknown = rows[0]?.current_hp;
  return typeof value === "number" ? value : null;
}

/**
 * Trusted attunement, charge and recharge rules of linked catalog items, by item ID, whatever the
 * viewer may see of them. A deleted item, or one of a deleted family, has none. The identity is the catalog item, so copies of one item share it.
 */
export async function readPcItemRules(db: SqlExecutor, itemIds: number[]): Promise<Map<number, PcItemRules>> {
  const unique = [...new Set(itemIds)];
  if (unique.length === 0) return new Map();
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT i.id, i.requires_attunement, i.attunement_note, JSON_EXTRACT(i.details, '$.charges') AS charges,
            JSON_UNQUOTE(JSON_EXTRACT(i.details, '$.recharge')) AS recharge,
            JSON_UNQUOTE(JSON_EXTRACT(i.details, '$.rechargeAmount')) AS recharge_amount
     FROM dnd5e.items i LEFT JOIN dnd5e.items f ON f.id = i.family_id
     WHERE i.id IN (${unique.map(() => "?").join(", ")}) AND i.deleted_at IS NULL AND f.deleted_at IS NULL`,
    unique
  );
  return new Map(rows.map(row => {
    const charges = readJsonColumn<unknown>(row.charges);
    const note = row.attunement_note as string | null;
    const recharge = itemRecharge({
      recharge: (row.recharge as string | null) ?? undefined, rechargeAmount: (row.recharge_amount as string | null) ?? undefined,
    });
    const optional = !row.requires_attunement && note === OPTIONAL_ITEM_ATTUNEMENT;
    const rules: PcItemRules = {
      ...(row.requires_attunement || optional
        ? {
          attunement: {
            identity: String(row.id),
            ...(optional ? { optional: true as const } : {}),
            ...(note && note !== OPTIONAL_ITEM_ATTUNEMENT ? { prerequisite: note } : {}),
          },
        }
        : {}),
      ...(typeof charges === "number" && Number.isSafeInteger(charges) && charges >= 1
        ? { chargeCapacity: Math.min(charges, PC_LIMITS.charges) }
        : {}),
      ...(recharge ? { recharge } : {}),
    };
    return [row.id as number, rules];
  }));
}

/** Store only a new build revision: a legacy PC without a build had a build-owned template field changed. */
export async function storePcBuildRevision(connection: SqlExecutor, entityId: number, revision: number): Promise<void> {
  await connection.execute(
    `INSERT INTO dnd5e.pc_sheets (entity_id, build_revision) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE build_revision = VALUES(build_revision)`,
    [entityId, revision]
  );
}

/** Used in the GET snapshot and rechecked after locking a character for a write. */
export async function hasSheetScope(connection: SqlExecutor, entityId: number, viewer: PcSheetViewer): Promise<boolean> {
  const [rows] = viewer.isGm
    ? await connection.execute<RowDataPacket[]>(
      "SELECT c.id FROM core.campaigns c WHERE c.id = ? AND c.archived_at IS NULL", [viewer.campaignId])
    : await connection.execute<RowDataPacket[]>(
      `SELECT c.id FROM core.campaigns c
       JOIN core.campaign_members m ON m.campaign_id = c.id AND m.user_id = ?
       JOIN core.campaign_party cp ON cp.campaign_id = c.id AND cp.entity_id = ?
       JOIN core.user_entities ue ON ue.entity_id = cp.entity_id AND ue.user_id = ?
       JOIN dnd5e.entities e ON e.id = cp.entity_id AND e.role = 'pc'
       WHERE c.id = ? AND c.archived_at IS NULL`,
      [viewer.userId, entityId, viewer.userId, viewer.campaignId]);
  return rows.length > 0;
}

export interface CatalogLinkRow extends RowDataPacket {
  id: number;
  kind: PcCatalogKind;
  families: string[];
  imported: number;
  choices: Array<Pick<PcCatalogChoice, "key" | "level" | "kind"> & { positions?: number[] }>;
  /** Every feat the option grants, by link position; a null ID for one that is not in the catalog. */
  grantedFeats: Array<{ id: number | null; position: number }> | null;
}

/** Only scoped links leave the model. A hidden or removed species can still identify its held lineage by choice key. */
export async function readPcCatalogLinks(connection: PoolConnection, optionIds: number[], viewer: PcSheetViewer, speciesId?: number) {
  const visible = pcCatalogOptionVisibility("o", { campaignId: viewer.campaignId, includeHidden: viewer.isGm });
  const [rows] = await connection.execute<(CatalogLinkRow & { inScope: number })[]>(
    `SELECT (${visible.sql}) AS inScope, o.id, o.kind, o.families, o.import_key IS NOT NULL AS imported, JSON_EXTRACT(o.content, '$.choices') AS choices,
              (SELECT JSON_ARRAYAGG(JSON_OBJECT('id', r.target_id, 'position', r.position)) FROM dnd5e.pc_catalog_relations r
               WHERE r.option_id = o.id AND r.relation = 'grant' AND r.target_kind = 'feat') AS grantedFeats
       FROM dnd5e.pc_catalog_options o
       WHERE o.id IN (${optionIds.map(() => "?").join(", ")})
       HAVING inScope OR o.id = ?`,
    [...visible.params, ...optionIds, speciesId ?? null]
  );
  const species = rows.find(row => row.id === speciesId && row.kind === "species");
  const lineageKey = species?.choices.find(choice => choice.kind === "lineage")?.key;
  return { rows: rows.filter(row => row.inScope), lineageKey };
}

/**
 * The current boards that may hold the character: the bound encounter, or for an unbound character
 * every current board whose snapshot lists the template. In selection order.
 */
export async function readLiveBoardCandidates(
  db: SqlExecutor, entityId: number, boundEncounterId: number | null,
): Promise<RowDataPacket[]> {
  const [boards] = await db.execute<RowDataPacket[]>(
    `SELECT sel.encounter_id, sel.campaign_id, e.name
     FROM core.campaign_current_encounters sel
     JOIN core.campaigns c ON c.id = sel.campaign_id AND c.archived_at IS NULL
     JOIN core.encounters e ON e.id = sel.encounter_id
     JOIN dnd5e.encounter_snapshots s ON s.encounter_id = sel.encounter_id
     WHERE ${boundEncounterId !== null ? "sel.encounter_id = ?" : "JSON_CONTAINS(s.snapshot, JSON_OBJECT('templateId', ?), '$.entityStates')"}
     ORDER BY sel.started_at, sel.encounter_id`,
    [boundEncounterId ?? entityId],
  );
  return boards;
}

/** Ids of the characters whose sheet is bound to the encounter. */
export async function readBoundCharacterIds(db: SqlExecutor, encounterId: number): Promise<number[]> {
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT entity_id FROM dnd5e.pc_sheets WHERE bound_encounter_id = ?", [encounterId],
  );
  return rows.map(row => Number(row.entity_id));
}

/** The template's role under FOR UPDATE, or undefined when there is no dnd5e.entities row. */
export async function lockTemplateRole(db: SqlExecutor, entityId: number): Promise<string | undefined> {
  const [rows] = await db.execute<RowDataPacket[]>("SELECT role FROM dnd5e.entities WHERE id = ? FOR UPDATE", [entityId]);
  return rows[0]?.role as string | undefined;
}

/** Locks the core.entities row. False when there is no such entity. */
export async function lockCoreEntity(db: SqlExecutor, entityId: number): Promise<boolean> {
  const [rows] = await db.execute<RowDataPacket[]>("SELECT id FROM core.entities WHERE id = ? FOR UPDATE", [entityId]);
  return rows.length > 0;
}

interface TemplateVitals {
  role: string;
  hp: number;
  current_hp: number | null;
  ability_scores: DnD5eEntityDetails["abilityScores"];
}

/** The template's vitals, including the scores for ability-based counter capacities. */
export async function readTemplateVitals(db: SqlExecutor, entityId: number, lock = false): Promise<TemplateVitals | undefined> {
  const [templates] = await db.execute<RowDataPacket[]>(
    `SELECT role, hp, current_hp, ability_scores FROM dnd5e.entities WHERE id = ?${lock ? " FOR UPDATE" : ""}`, [entityId],
  );
  return templates[0] as TemplateVitals | undefined;
}

/** Stable identities only, including earlier, renamed and now-private links. Never return catalog data to a reader. */
export async function readRangerPrintings(db: SqlExecutor) {
  const options = {
    ranger: "class:ranger|xphb", hunter: "class:hunter|wow", demon: "class:demon hunter|wow", legacy: "class:ranger|phb",
    tireless: "classFeature:tireless|ranger|xphb|10|xphb",
    relentless: "classFeature:relentless hunter|ranger|xphb|13|xphb", foeSlayer: "classFeature:foe slayer|ranger|xphb|20|xphb",
    beastMaster: "subclass:beast master|ranger|xphb|xphb", beastHeading: "subclassFeature:beast master|ranger|xphb|beast master|xphb|3|xphb", companion: "subclassFeature:primal companion|ranger|xphb|beast master|xphb|3|xphb",
    training: "subclassFeature:exceptional training|ranger|xphb|beast master|xphb|7|xphb",
    fury: "subclassFeature:bestial fury|ranger|xphb|beast master|xphb|11|xphb",
    share: "subclassFeature:share spells|ranger|xphb|beast master|xphb|15|xphb",
    beastMastery: "subclass:beast master|hunter|wow|wow", petSpecialization: "classFeature:pet specialization|ranger|xphb|6|wow",
    olderBeastMaster: "subclass:beast master|ranger|xphb|phb", olderHeading: "subclassFeature:beast master|ranger|phb|beast master|phb|3|phb",
    bond: "subclassFeature:ranger's companion|ranger|phb|beast master|phb|3|phb",
    olderCompanion: "subclassFeature:primal companion|ranger|phb|beast master|phb|3|tce",
    olderTraining: "subclassFeature:exceptional training|ranger|phb|beast master|phb|7|phb",
    olderFury: "subclassFeature:bestial fury|ranger|phb|beast master|phb|11|phb",
    olderShare: "subclassFeature:share spells|ranger|phb|beast master|phb|15|phb",
    winterWalker: "subclass:winter walker|ranger|xphb|frhof", winterHeading: "subclassFeature:winter walker|ranger|xphb|winter walker|frhof|3|frhof",
    rime: "subclassFeature:hunter's rime|ranger|xphb|winter walker|frhof|3|frhof", haunt: "subclassFeature:frozen haunt|ranger|xphb|winter walker|frhof|15|frhof",
    drakewarden: "subclass:drakewarden|ranger|xphb|ftd", drakeHeading: "subclassFeature:drakewarden|ranger|phb|drakewarden|ftd|3|ftd",
    drake: "subclassFeature:drake companion|ranger|phb|drakewarden|ftd|3|ftd", fang: "subclassFeature:bond of fang and scale|ranger|phb|drakewarden|ftd|7|ftd",
    breath: "subclassFeature:drake's breath|ranger|phb|drakewarden|ftd|11|ftd", perfected: "subclassFeature:perfected bond|ranger|phb|drakewarden|ftd|15|ftd",
    original: "subclass:fey wanderer|ranger|phb|tce", inherited: "subclass:fey wanderer|ranger|xphb|tce",
    revised: "subclass:fey wanderer|ranger|xphb|xphb",
    misty: "subclassFeature:misty wanderer|ranger|phb|fey wanderer|tce|15|tce",
    revisedMisty: "subclassFeature:misty wanderer|ranger|xphb|fey wanderer|xphb|15|xphb",
  };
  const spells = {
    mark: "hunter's mark|xphb", summon: "summon fey|xphb", olderSummon: "summon fey|tce",
    step: "misty step|xphb", olderStep: "misty step|phb",
  };
  const [rows] = await db.execute<(RowDataPacket & { id: number; import_key: string })[]>(
    `SELECT id, import_key FROM dnd5e.pc_catalog_options
      WHERE import_key IN (${Object.keys(options).map(() => "?").join(", ")}) AND kind = SUBSTRING_INDEX(import_key, ':', 1)
     UNION ALL SELECT id, import_key FROM dnd5e.spells WHERE import_key IN (${Object.keys(spells).map(() => "?").join(", ")})`,
    [...Object.values(options), ...Object.values(spells)],
  );
  const byKey = new Map(rows.map(row => [row.import_key, row.id]));
  const id = (key: keyof typeof options) => byKey.get(options[key]);
  return {
    classes: new Set([id("ranger"), id("hunter"), id("demon")].filter(value => value !== undefined)),
    beastMaster: id("beastMaster"), heading: id("beastHeading"), companion: id("companion"), beastMastery: id("beastMastery"), petSpecialization: id("petSpecialization"), tireless: id("tireless"), mark: byKey.get(spells.mark),
    training: id("training"), fury: id("fury"), share: id("share"),
    olderBeastMaster: id("olderBeastMaster"), olderHeading: id("olderHeading"), bond: id("bond"), olderCompanion: id("olderCompanion"),
    olderTraining: id("olderTraining"), olderFury: id("olderFury"), olderShare: id("olderShare"),
    drakewarden: id("drakewarden"), drakeHeading: id("drakeHeading"), drake: id("drake"), fang: id("fang"), breath: id("breath"), perfected: id("perfected"),
    ranger: id("ranger"), hunter: id("hunter"), legacy: id("legacy"),
    winterWalker: id("winterWalker"), winterHeading: id("winterHeading"), rime: id("rime"), haunt: id("haunt"),
    relentless: id("relentless"), foeSlayer: id("foeSlayer"),
    original: id("original"), inherited: id("inherited"), revised: id("revised"),
    misty: id("misty"), revisedMisty: id("revisedMisty"),
    summon: byKey.get(spells.summon), olderSummon: byKey.get(spells.olderSummon),
    step: byKey.get(spells.step), olderStep: byKey.get(spells.olderStep),
  };
}
