import { readLivePc } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import type { PoolConnection } from "mysql2/promise";
import { ConflictError, ValidationError } from "src/api/HttpErrors.js";
import type {
  PcAbility, PcBuild, PcCalculatedModifier, PcCalculatedSheet, PcInventoryRow, PcModifierInput, PcSkill,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { ABILITY_KEYS, PLAYER_CHARACTER_SIZES } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { pcDerivedSize, pcVitalEffects } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { PC_BUILD_ENTITY_FIELDS } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import {
  calculatePcSheet, initialPcPlayState, validatePcBuild, PC_LIMITS, PC_SKILL_ABILITIES,
} from "shared/domain/encounters/dnd5e/pcSheet.js";
import { dnd5eEntityDbToDomain, dnd5eEntityToWriteDb } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { readEntity, updateEntity } from "../compendium/entities/dnd5e/dnd5eEntityModel.js";
import type { DnD5eEntityUpdateDB } from "../compendium/entities/dnd5e/types.js";
import {
  lockPcSheetRow, readPcCurrentHp, readPcSheetRow, samePcJson, storePcBuild, storePcBuildRevision, storePcCurrentHp, storePcPlay,
} from "./pcSheetModel.js";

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
  // A selected formula opts into derivation. Persist that choice so losing its last owner
  // cannot turn the last written AC into a manual override when the selection is cleared.
  const { armor } = build;
  const deriving = armor.manual === undefined && armor.selectedId !== undefined
    && !armor.options.some(option => option.id === armor.selectedId);
  return {
    ...build,
    armor: deriving ? { ...armor, manual: null } : armor,
    skills: explicitTotals(build.skills, SKILLS, key => stored ? stored.skills[key]?.totalOverride : legacySkills.get(key)),
    saves: explicitTotals(build.saves, ABILITY_KEYS, key => stored ? stored.saves[key]?.totalOverride : legacySaves.get(key)),
    passivePerceptionOverride: build.passivePerceptionOverride !== undefined
      ? build.passivePerceptionOverride
      : (stored ? stored.passivePerceptionOverride : entity.passivePerception) ?? null,
  };
}

const statText = (modifier: PcCalculatedModifier): string => modifier.overrideText
  ?? (typeof modifier.total === "number" ? (modifier.total >= 0 ? `+${modifier.total}` : String(modifier.total)) : modifier.total);

// The stat block lists trained, adjusted, overridden, item-improved or granted totals, as hand-written stat blocks do.
const notable = (modifier: PcCalculatedModifier) => modifier.rank === "proficient" || modifier.rank === "expertise"
  || modifier.override !== undefined || modifier.adjustment !== 0 || modifier.items !== undefined || modifier.grantedBy !== undefined;

function statTotals<K extends string>(totals: Record<K, PcCalculatedModifier>, keys: readonly K[], custom: Record<string, string>) {
  return { ...Object.fromEntries(keys.filter(key => notable(totals[key])).map(key => [key, statText(totals[key])])), ...custom };
}

/** The stat-block values a build writes through (custom legacy skill/save keys are kept). */
export function pcStatBlockFields(build: PcBuild, calculated: PcCalculatedSheet) {
  const size = pcDerivedSize(build, calculated.level);
  return {
    languages: [...build.training.languages],
    ...(build.story.alignment !== undefined ? { alignment: build.story.alignment } : {}),
    skills: statTotals(calculated.skills, SKILLS, calculated.customSkills),
    saves: statTotals(calculated.saves, ABILITY_KEYS, calculated.customSaves),
    ac: calculated.ac.total,
    ...(size !== undefined ? { size } : {}),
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
  const { ac, skills, saves, passivePerception, size } =
    pcStatBlockFields(build, calculatePcSheet(entity, build, play ?? initialPcPlayState(), rows));
  const current = {
    ac: entity.ac, skills: entity.skills ?? {}, saves: entity.saves ?? {}, passivePerception: entity.passivePerception,
    size: size === undefined ? undefined : entity.size,
  };
  const next = { ac, skills, saves, passivePerception, size };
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
    if (data.size !== undefined && data.size !== before.size && data.size !== calculated.size && pcVitalEffects(edited).size) {
      const size = PLAYER_CHARACTER_SIZES.find(candidate => candidate === data.size);
      if (!size) throw new ValidationError("Invalid entity data.", [{ path: "size", message: "Invalid character size." }]);
      edited.sizeOverride = size;
    }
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
      ...(fields.size !== undefined ? { size: fields.size } : {}),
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
