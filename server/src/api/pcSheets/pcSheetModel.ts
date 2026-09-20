import { readLivePc } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { SqlExecutor } from "src/db.js";
import { ConflictError, ValidationError } from "src/api/HttpErrors.js";
import type {
  PcAbility, PcBuild, PcCalculatedModifier, PcCalculatedSheet, PcInventoryRow, PcItemRules, PcModifierInput, PcPlayState, PcSkill,
} from "shared/DTO/pcSheets/types.js";
import { itemRecharge, OPTIONAL_ITEM_ATTUNEMENT } from "shared/domain/dnd5e/item.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { ABILITY_KEYS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { PC_BUILD_ENTITY_FIELDS } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import {
  calculatePcSheet, initialPcPlayState, validatePcBuild, PC_LIMITS, PC_SKILL_ABILITIES,
} from "shared/domain/encounters/dnd5e/pcSheet.js";
import { dnd5eEntityDbToDomain, dnd5eEntityToWriteDb } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { readEntity, updateEntity } from "../compendium/entities/dnd5e/dnd5eEntityModel.js";
import type { DnD5eEntityUpdateDB } from "../compendium/entities/dnd5e/types.js";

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

/** A pc_sheets row as stored, or its defaults when there is none. */
export interface PcSheetRow {
  build: PcBuild | null;
  play: PcPlayState | null;
  buildRevision: number;
  playRevision: number;
  /** Advances only when carried vitals (HP, temporary HP, exhaustion, lasting conditions) change. */
  carryRevision: number;
  binding: PcSheetBinding | null;
  authorityInitializedAt: Date | null;
}

const EMPTY_ROW: PcSheetRow = {
  build: null, play: null, buildRevision: 0, playRevision: 0, carryRevision: 0, binding: null, authorityInitializedAt: null,
};

/** Structural equality of JSON documents, ignoring key order (MySQL JSON columns reorder keys). */
export function samePcJson(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): unknown => Array.isArray(value)
    ? value.map(canonical)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
        .map(([key, entry]) => [key, canonical(entry)]))
      : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function readJsonColumn<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  return (typeof value === "string" ? JSON.parse(value) : value) as T;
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
    play: readJsonColumn<PcPlayState>(row.play),
    buildRevision: Number(row.build_revision),
    playRevision: Number(row.play_revision),
    carryRevision: Number(row.carry_revision),
    binding: row.bound_encounter_id === null || row.bound_instance_id === null
      ? null
      : { encounterId: Number(row.bound_encounter_id), instanceId: Number(row.bound_instance_id) },
    authorityInitializedAt: (row.authority_initialized_at as Date | null) ?? null,
  };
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
 */
export async function storePcPlay(
  connection: SqlExecutor,
  entityId: number,
  play: PcPlayState | null,
  revisions: { play: number; carry: number }
): Promise<void> {
  await connection.execute(
    `INSERT INTO dnd5e.pc_sheets (entity_id, play, play_revision, carry_revision) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE play = COALESCE(VALUES(play), play), play_revision = VALUES(play_revision),
       carry_revision = VALUES(carry_revision)`,
    [entityId, play === null ? null : JSON.stringify(play), revisions.play, revisions.carry]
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

// ─── Stat-block fields owned by the build ────────────────────────────────────
// Once a PC has a build, it owns the fields the legacy stat block also has: languages, alignment and
// the derived skills, saves, AC and passive Perception. A sheet save writes them through to the stat
// block encounters and the Compendium read; a legacy template save of one of them updates the build
// (syncPcBuildWithTemplateWrite). A stored build states every standard skill and save total
// explicitly (an override, or null to derive), so written-through values never read back as
// legacy overrides.

const SKILLS = Object.keys(PC_SKILL_ABILITIES) as PcSkill[];
const normalizedKey = (key: string) => key.trim().toLowerCase().replaceAll("_", " ");

function standardTotals(legacy: Record<string, string> | null | undefined, keys: readonly string[]): Map<string, string> {
  const totals = new Map<string, string>();
  for (const [key, text] of Object.entries(legacy ?? {})) {
    const standard = normalizedKey(key);
    if (keys.includes(standard) && !totals.has(standard)) totals.set(standard, text);
  }
  return totals;
}

function explicitTotals<K extends string>(
  inputs: Partial<Record<K, PcModifierInput>>, keys: readonly K[], fallback: (key: K) => PcModifierInput["totalOverride"],
): Partial<Record<K, PcModifierInput>> {
  return Object.fromEntries(keys.map(key => {
    const input = inputs[key] ?? {};
    return [key, input.totalOverride !== undefined ? input : { ...input, totalOverride: fallback(key) ?? null }];
  })) as Partial<Record<K, PcModifierInput>>;
}

/**
 * Every standard skill/save and passive Perception gets an explicit override or null (derive). A
 * total the request leaves out keeps the stored build's choice; before the first build, a legacy
 * stat-block total stays a manual override until a human derives it. (After write-through the stat
 * block holds derived values, which must never be taken for overrides.)
 */
export function normalizePcBuildOverrides(
  build: PcBuild, entity: Pick<DnD5eEntityDetails, "skills" | "saves" | "passivePerception">, stored: PcBuild | null,
): PcBuild {
  const legacySkills = standardTotals(entity.skills, SKILLS);
  const legacySaves = standardTotals(entity.saves, ABILITY_KEYS);
  return {
    ...build,
    skills: explicitTotals(build.skills, SKILLS, key => stored ? stored.skills[key]?.totalOverride : legacySkills.get(key)),
    saves: explicitTotals(build.saves, ABILITY_KEYS, key => stored ? stored.saves[key]?.totalOverride : legacySaves.get(key)),
    passivePerceptionOverride: build.passivePerceptionOverride !== undefined
      ? build.passivePerceptionOverride
      : (stored ? stored.passivePerceptionOverride : entity.passivePerception) ?? null,
  };
}

const statText = (modifier: PcCalculatedModifier): string => modifier.overrideText
  ?? (typeof modifier.total === "number" ? (modifier.total >= 0 ? `+${modifier.total}` : String(modifier.total)) : modifier.total);

// The stat block lists trained, adjusted, overridden or item-improved totals, as hand-written stat blocks do.
const notable = (modifier: PcCalculatedModifier) => modifier.rank === "proficient" || modifier.rank === "expertise"
  || modifier.override !== undefined || modifier.adjustment !== 0 || modifier.items !== undefined;

function statTotals<K extends string>(totals: Record<K, PcCalculatedModifier>, keys: readonly K[], custom: Record<string, string>) {
  return { ...Object.fromEntries(keys.filter(key => notable(totals[key])).map(key => [key, statText(totals[key])])), ...custom };
}

/** The stat-block values a build writes through (custom legacy skill/save keys are kept). */
export function pcStatBlockFields(build: PcBuild, calculated: PcCalculatedSheet) {
  return {
    languages: [...build.training.languages],
    ...(build.story.alignment !== undefined ? { alignment: build.story.alignment } : {}),
    skills: statTotals(calculated.skills, SKILLS, calculated.customSkills),
    saves: statTotals(calculated.saves, ABILITY_KEYS, calculated.customSaves),
    ac: calculated.ac.total,
    passivePerception: calculated.passivePerception.total,
  } satisfies UpdateEntityRequest;
}

/**
 * After an inventory write under the entity's lock: brings the stat-block totals that worn items change
 * up to date. The build is the same, so its revision is too. Before a first build the stat block is the
 * GM's own. `rows` carry their `rules`.
 */
export async function syncPcStatBlock(connection: PoolConnection, entityId: number, rows: readonly PcInventoryRow[]): Promise<void> {
  const { build, play } = await readPcSheetRow(connection, entityId);
  if (!build) return;
  const stored = await readEntity(connection, entityId);
  if (!stored || stored.role !== "pc") return;
  const entity = dnd5eEntityDbToDomain(stored);
  const { ac, skills, saves, passivePerception } =
    pcStatBlockFields(build, calculatePcSheet(entity, build, play ?? initialPcPlayState(), rows));
  const current = { ac: entity.ac, skills: entity.skills ?? {}, saves: entity.saves ?? {}, passivePerception: entity.passivePerception };
  const next = { ac, skills, saves, passivePerception };
  if (!samePcJson(current, next)) await updateEntity(connection, entityId, dnd5eEntityToWriteDb(next));
}

function sameTotal(text: string, modifier: PcCalculatedModifier): boolean {
  const trimmed = text.trim();
  return /^[+-]?\d+$/.test(trimmed) ? modifier.total === Number(trimmed) : trimmed === statText(modifier).trim();
}

/**
 * A legacy total that differs from the build's current total becomes that key's manual override. A
 * key the build lists on the stat block that the sent object leaves out or blanks is cleared: the
 * build stops training, adjusting or overriding it (conditional bonuses stay). What the stat block
 * already showed is not an edit: an item changed or hidden since the last write leaves it outdated.
 */
function adoptLegacyTotals<K extends string>(
  inputs: Partial<Record<K, PcModifierInput>>, legacy: Record<string, string> | null,
  shown: Record<string, string> | undefined, totals: Record<K, PcCalculatedModifier>, keys: readonly K[],
): void {
  const sent = standardTotals(legacy, keys);
  const before = standardTotals(shown, keys);
  for (const key of keys) {
    const text = sent.get(key);
    if (text === before.get(key)) continue;
    if (text === undefined || text.trim() === "") {
      if (!notable(totals[key])) continue;
      const conditional = inputs[key]?.conditional;
      inputs[key] = { ...(conditional ? { conditional } : {}), totalOverride: null };
    } else if (!sameTotal(text, totals[key])) {
      inputs[key] = { ...inputs[key], totalOverride: text };
    }
  }
}

/** Store only a new build revision: a legacy PC without a build had a build-owned template field changed. */
export async function storePcBuildRevision(connection: SqlExecutor, entityId: number, revision: number): Promise<void> {
  await connection.execute(
    `INSERT INTO dnd5e.pc_sheets (entity_id, build_revision) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE build_revision = VALUES(build_revision)`,
    [entityId, revision]
  );
}

/** Stored current HP under a new maximum: lowered to it, never raised (null stays full). */
export const clampPcCurrentHp = (currentHp: number | null, maxHp: number): number | null =>
  currentHp !== null && currentHp > maxHp ? maxHp : currentHp;

const revisionLimit = () => new ConflictError("The revision limit has been reached.");

export interface PcTemplateWrite {
  /** The template write to store, with the build's stat-block fields written through. */
  data: DnD5eEntityUpdateDB;
  /** After storing `data`, in the same transaction: advance the sheet's revisions for what changed. */
  finish(): Promise<void>;
}

/**
 * A legacy template save (GM entity editor or PUT /mine/:id) of a PC, inside that save's
 * transaction after the template claim locked the core and D&D rows.
 * - With a build, overlapping fields it changes update the build, and the build's fields are
 *   written through to the same save (see adoptLegacyTotals for skills and saves).
 * - With or without a build, a change to any template field a build save may replace
 *   (PC_BUILD_ENTITY_FIELDS) advances the build revision once, so an older build save is stale.
 * - A changed maximum HP clamps stored current HP and advances the play and carry revisions.
 * NPCs and role changes keep the legacy behaviour unchanged.
 * `loadRows` reads the carried rows with their `rules`, only for a character with a build.
 */
export async function syncPcBuildWithTemplateWrite(
  connection: PoolConnection, entityId: number, data: DnD5eEntityUpdateDB, loadRows: () => Promise<readonly PcInventoryRow[]>,
): Promise<PcTemplateWrite> {
  const stored = await readEntity(connection, entityId);
  if (!stored || stored.role !== "pc") return { data, finish: () => Promise.resolve() };
  const row = await lockPcSheetRow(connection, entityId);
  const demoting = data.role !== undefined && data.role !== "pc";
  if ((demoting || (data.hp !== undefined && data.hp !== stored.hp)) && await readLivePc(connection, entityId, row)) {
    throw new ConflictError(demoting ? "End the live encounter before changing the character's role."
      : "Change maximum HP on the live encounter board.");
  }
  if (demoting) {
    return { data, finish: () => Promise.resolve() };
  }

  const before = dnd5eEntityDbToDomain(stored);
  let build = row.build;
  let synced = data;
  if (row.build) {
    const play = row.play ?? initialPcPlayState();
    const rows = await loadRows();
    const calculated = calculatePcSheet(before, row.build, play, rows);
    const edited = structuredClone(row.build);
    if (data.languages !== undefined) edited.training.languages = [...(data.languages ?? [])];
    if (data.alignment !== undefined) edited.story.alignment = data.alignment;
    if (data.skills !== undefined) adoptLegacyTotals(edited.skills, data.skills, before.skills, calculated.skills, SKILLS);
    if (data.saves !== undefined) adoptLegacyTotals<PcAbility>(edited.saves, data.saves, before.saves, calculated.saves, ABILITY_KEYS);
    if (data.ac !== undefined && data.ac !== before.ac && data.ac !== calculated.ac.total) edited.armor = { ...edited.armor, manual: data.ac };
    if (data.passive_perception !== undefined && data.passive_perception !== (before.passivePerception ?? null)
      && data.passive_perception !== calculated.passivePerception.total) {
      edited.passivePerceptionOverride = data.passive_perception;
    }

    const next: DnD5eEntityDetails = {
      ...before,
      abilityScores: data.ability_scores ?? before.abilityScores,
      ac: data.ac ?? before.ac,
      skills: data.skills === undefined ? before.skills : data.skills ?? undefined,
      saves: data.saves === undefined ? before.saves : data.saves ?? undefined,
      passivePerception: data.passive_perception === undefined ? before.passivePerception : data.passive_perception ?? undefined,
    };
    const normalized = normalizePcBuildOverrides(edited, next, row.build);
    const issues = validatePcBuild(normalized);
    if (issues.length > 0) {
      throw new ValidationError("Invalid entity data.", issues.map(issue => ({ path: issue.field, message: issue.message })));
    }
    if (!samePcJson(normalized, row.build)) build = normalized;
    const fields = pcStatBlockFields(normalized, calculatePcSheet(next, normalized, play, rows));
    synced = {
      ...data,
      languages: fields.languages,
      ...(fields.alignment !== undefined ? { alignment: fields.alignment } : {}),
      skills: fields.skills,
      saves: fields.saves,
      ac: fields.ac,
      passive_perception: fields.passivePerception,
    };
  }

  return {
    data: synced,
    finish: async () => {
      const saved = await readEntity(connection, entityId);
      if (!saved) return;
      const after = dnd5eEntityDbToDomain(saved);
      const owned = (Object.keys(PC_BUILD_ENTITY_FIELDS) as (keyof typeof PC_BUILD_ENTITY_FIELDS)[])
        .some(key => !samePcJson(before[key] ?? null, after[key] ?? null));
      if (owned || build !== row.build) {
        if (row.buildRevision >= PC_LIMITS.revision) throw revisionLimit();
        if (build && build !== row.build) await storePcBuild(connection, entityId, build, row.buildRevision + 1);
        else await storePcBuildRevision(connection, entityId, row.buildRevision + 1);
      }
      if (after.hp !== before.hp) {
        if (row.playRevision >= PC_LIMITS.revision || row.carryRevision >= PC_LIMITS.revision) throw revisionLimit();
        const currentHp = await readPcCurrentHp(connection, entityId);
        const clamped = clampPcCurrentHp(currentHp, after.hp);
        if (clamped !== currentHp) await storePcCurrentHp(connection, entityId, clamped);
        await storePcPlay(connection, entityId, null, { play: row.playRevision + 1, carry: row.carryRevision + 1 });
      }
    },
  };
}
