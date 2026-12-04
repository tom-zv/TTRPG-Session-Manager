import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { SqlExecutor } from "src/db.js";
import { ValidationError } from "src/api/HttpErrors.js";
import type {
  PcAbility, PcBuild, PcCalculatedModifier, PcCalculatedSheet, PcItemRules, PcModifierInput, PcPlayState, PcSkill,
} from "shared/DTO/pcSheets/types.js";
import { OPTIONAL_ITEM_ATTUNEMENT } from "shared/domain/dnd5e/item.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { ABILITY_KEYS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import {
  calculatePcSheet, initialPcPlayState, validatePcBuild, PC_LIMITS, PC_SKILL_ABILITIES,
} from "shared/domain/encounters/dnd5e/pcSheet.js";
import { dnd5eEntityDbToDomain } from "src/utils/format-transformers/encounter-transformers/dnd5e/entity-transformer.js";
import { readEntity } from "./dnd5eEntityModel.js";
import type { DnD5eEntityUpdateDB } from "./types.js";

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
export const lockPcSheetRow = (connection: PoolConnection, entityId: number): Promise<PcSheetRow> =>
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
  connection: PoolConnection,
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
  connection: PoolConnection,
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
export async function storePcCurrentHp(connection: PoolConnection, entityId: number, currentHp: number | null): Promise<void> {
  await connection.execute("UPDATE dnd5e.entities SET current_hp = ? WHERE id = ?", [currentHp, entityId]);
}

/** The stored current HP of a character (null: full), read on the caller's connection. */
export async function readPcCurrentHp(db: SqlExecutor, entityId: number): Promise<number | null> {
  const [rows] = await db.execute<RowDataPacket[]>("SELECT current_hp FROM dnd5e.entities WHERE id = ?", [entityId]);
  const value: unknown = rows[0]?.current_hp;
  return typeof value === "number" ? value : null;
}

/**
 * Trusted attunement and charge rules of linked catalog items, by item ID, whatever the viewer may
 * see of them. The identity is the catalog item, so copies of one item share it.
 */
export async function readPcItemRules(db: SqlExecutor, itemIds: number[]): Promise<Map<number, PcItemRules>> {
  const unique = [...new Set(itemIds)];
  if (unique.length === 0) return new Map();
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT id, requires_attunement, attunement_note, JSON_EXTRACT(details, '$.charges') AS charges
     FROM dnd5e.items WHERE id IN (${unique.map(() => "?").join(", ")})`,
    unique
  );
  return new Map(rows.map(row => {
    const charges = readJsonColumn<unknown>(row.charges);
    const note = row.attunement_note as string | null;
    const rules: PcItemRules = {
      ...(row.requires_attunement
        ? { attunement: { identity: String(row.id), ...(note && note !== OPTIONAL_ITEM_ATTUNEMENT ? { prerequisite: note } : {}) } }
        : {}),
      ...(typeof charges === "number" && Number.isSafeInteger(charges) && charges >= 1
        ? { chargeCapacity: Math.min(charges, PC_LIMITS.charges) }
        : {}),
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

// The stat block lists trained, adjusted or overridden totals, as hand-written stat blocks do.
const notable = (modifier: PcCalculatedModifier) => modifier.rank === "proficient" || modifier.rank === "expertise"
  || modifier.override !== undefined || modifier.adjustment !== 0;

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

function sameTotal(text: string, modifier: PcCalculatedModifier): boolean {
  const trimmed = text.trim();
  return /^[+-]?\d+$/.test(trimmed) ? modifier.total === Number(trimmed) : trimmed === statText(modifier).trim();
}

/** A legacy total that differs from the build's current total becomes that key's manual override. */
function adoptLegacyTotals<K extends string>(
  inputs: Partial<Record<K, PcModifierInput>>, legacy: Record<string, string> | null,
  totals: Record<K, PcCalculatedModifier>, keys: readonly K[],
): void {
  for (const [key, text] of Object.entries(legacy ?? {})) {
    const standard = normalizedKey(key) as K;
    if (!keys.includes(standard) || sameTotal(text, totals[standard])) continue;
    inputs[standard] = { ...inputs[standard], totalOverride: text };
  }
}

/**
 * A legacy template save (GM entity editor or PUT /mine/:id) of a PC with a build, inside that
 * save's transaction after the template claim locked the core and D&D rows: overlapping fields it
 * changes update the build (advancing its revision), and the build's fields are written through to
 * the same save. Characters without a build, and NPCs, keep the legacy behaviour unchanged.
 */
export async function syncPcBuildWithTemplateWrite(
  connection: PoolConnection, entityId: number, data: DnD5eEntityUpdateDB,
): Promise<DnD5eEntityUpdateDB> {
  const row = await lockPcSheetRow(connection, entityId);
  if (!row.build) return data;
  const stored = await readEntity(connection, entityId);
  if (!stored || stored.role !== "pc" || (data.role !== undefined && data.role !== "pc")) return data;

  const before = dnd5eEntityDbToDomain(stored);
  const play = row.play ?? initialPcPlayState();
  const calculated = calculatePcSheet(before, row.build, play);
  const build = structuredClone(row.build);
  if (data.languages !== undefined) build.training.languages = [...(data.languages ?? [])];
  if (data.alignment !== undefined) build.story.alignment = data.alignment;
  if (data.skills !== undefined) adoptLegacyTotals(build.skills, data.skills, calculated.skills, SKILLS);
  if (data.saves !== undefined) adoptLegacyTotals<PcAbility>(build.saves, data.saves, calculated.saves, ABILITY_KEYS);
  if (data.ac !== undefined && data.ac !== calculated.ac.total) build.armor = { ...build.armor, manual: data.ac };
  if (data.passive_perception !== undefined && data.passive_perception !== calculated.passivePerception.total) {
    build.passivePerceptionOverride = data.passive_perception;
  }

  const next: DnD5eEntityDetails = {
    ...before,
    abilityScores: data.ability_scores ?? before.abilityScores,
    ac: data.ac ?? before.ac,
    skills: data.skills === undefined ? before.skills : data.skills ?? undefined,
    saves: data.saves === undefined ? before.saves : data.saves ?? undefined,
    passivePerception: data.passive_perception === undefined ? before.passivePerception : data.passive_perception ?? undefined,
  };
  const normalized = normalizePcBuildOverrides(build, next, row.build);
  const issues = validatePcBuild(normalized);
  if (issues.length > 0) {
    throw new ValidationError("Invalid entity data.", issues.map(issue => ({ path: issue.field, message: issue.message })));
  }
  if (!samePcJson(normalized, row.build)) {
    await storePcBuild(connection, entityId, normalized, row.buildRevision + 1);
  }
  const fields = pcStatBlockFields(normalized, calculatePcSheet(next, normalized, play));
  return {
    ...data,
    languages: fields.languages,
    ...(fields.alignment !== undefined ? { alignment: fields.alignment } : {}),
    skills: fields.skills,
    saves: fields.saves,
    ac: fields.ac,
    passive_perception: fields.passivePerception,
  };
}
