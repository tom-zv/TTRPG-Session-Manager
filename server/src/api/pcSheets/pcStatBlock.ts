import { readLivePc } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import type { PoolConnection } from "mysql2/promise";
import { ConflictError, ValidationError } from "src/api/HttpErrors.js";
import type {
  PcAbility, PcBuild, PcCalculatedModifier, PcCalculatedSheet, PcInventoryRow, PcModifierInput, PcSkill,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { ABILITY_KEYS, PLAYER_CHARACTER_SIZES } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { pcDerivedSize, pcMaximumBonus, pcRebasedCredit, pcSettledMaximum, pcVitalEffects, pcWithRebasedCovered } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { pcSettledLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { PC_BUILD_ENTITY_FIELDS } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import {
  calculatePcSheet, initialPcPlayState, validatePcBuild, PC_LIMITS, PC_SKILL_ABILITIES,
} from "shared/domain/encounters/dnd5e/pcSheet.js";
import { workshopGear } from "shared/domain/encounters/dnd5e/artificer/benefits.js";
import { sameJson } from "shared/domain/sameJson.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import { dnd5eEntityDbToDomain, dnd5eEntityToWriteDb } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { readEntity, updateEntity } from "../compendium/entities/dnd5e/dnd5eEntityModel.js";
import type { DnD5eEntityUpdateDB } from "../compendium/entities/dnd5e/types.js";
import { hasTypedStatBlockNumber, statBlockPassivePerception } from "./passivePerceptionState.js";
import {
  lockPcSheetRow, readPcCurrentHp, readPcSheetRow, storePcBuild, storePcBuildRevision, storePcCurrentHp, storePcPlay, type PcSheetRow,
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

// The stat block lists trained (half included), adjusted, overridden, item-improved or granted totals, as hand-written stat blocks do.
const notable = (modifier: PcCalculatedModifier) => modifier.rank !== "none"
  || modifier.override !== undefined || modifier.adjustment !== 0 || modifier.items !== undefined || modifier.grantedBy !== undefined;

function statTotals<K extends string>(totals: Record<K, PcCalculatedModifier>, keys: readonly K[], custom: Record<string, string>) {
  return { ...Object.fromEntries(keys.filter(key => notable(totals[key])).map(key => [key, statText(totals[key])])), ...custom };
}

/**
 * The stat-block values a build writes through (custom legacy skill/save keys are kept). A stat block has no field for
 * Initiative: a total other than the Dexterity modifier it shows is its printed line, as a creature's is (C14-1-R4).
 */
export function pcStatBlockFields(build: PcBuild, calculated: PcCalculatedSheet, { dex }: Pick<DnD5eEntityDetails["abilityScores"], "dex">) {
  const size = pcDerivedSize(build, calculated.level);
  const initiative = statText(calculated.initiative);
  const shown = statText({ ...calculated.initiative, overrideText: undefined, total: scoreModifier(dex) });
  return {
    languages: [...build.training.languages],
    ...(build.story.alignment !== undefined ? { alignment: build.story.alignment } : {}),
    skills: statTotals(calculated.skills, SKILLS, calculated.customSkills),
    saves: statTotals(calculated.saves, ABILITY_KEYS, calculated.customSaves),
    ac: calculated.ac.total,
    ...(size !== undefined ? { size } : {}),
    passivePerception: calculated.passivePerception.total,
    // A typed total that reads as HTML is refused on a printed line.
    printedDetails: initiative === shown || /<[a-z/!]/i.test(initiative) ? null : { initiative },
  } satisfies UpdateEntityRequest;
}

/** The sheet row and current HP after a write settled the maximum HP. */
export interface SettledVitals {
  row: PcSheetRow;
  currentHp: number | null;
}

/**
 * Books the whole owed HP bonus when an inventory write changed what items add to it (the bonus of the rows `before` and
 * `after` differs), as `settleMaxHp` does: a full character stays full and a lower maximum clamps. Any other write settles
 * nothing, so an unrelated Gear edit never moves HP. While an encounter holds the character the amount stays owed.
 */
async function settleItemHitPoints(
  connection: PoolConnection, entityId: number, { hp, abilityScores: { con } }: DnD5eEntityDetails,
  before: readonly PcInventoryRow[], after: readonly PcInventoryRow[],
): Promise<(SettledVitals & { hp: number }) | undefined> {
  const row = await lockPcSheetRow(connection, entityId);
  const { build } = row;
  if (!build || pcMaximumBonus(build, con, before) === pcMaximumBonus(build, con, after) || await readLivePc(connection, entityId, row)) return;
  const { maximum, credit } = pcSettledMaximum(build, after, { base: hp, credit: build.hpCredit, held: con, con });
  if (credit === (build.hpCredit ?? 0)) return;
  const moved = maximum !== hp;
  if (row.buildRevision >= PC_LIMITS.revision || (moved && (row.playRevision >= PC_LIMITS.revision || row.carryRevision >= PC_LIMITS.revision))) {
    throw revisionLimit();
  }
  const credited: PcBuild = { ...build, hpCredit: credit };
  if (credit === 0) delete credited.hpCredit;
  const settled: PcSheetRow = {
    ...row, build: credited, buildRevision: row.buildRevision + 1,
    playRevision: row.playRevision + Number(moved), carryRevision: row.carryRevision + Number(moved),
  };
  await storePcBuild(connection, entityId, credited, settled.buildRevision);
  const stored = await readPcCurrentHp(connection, entityId);
  const currentHp = stored === hp && maximum > hp ? maximum : clampPcCurrentHp(stored, maximum);
  if (currentHp !== stored) await storePcCurrentHp(connection, entityId, currentHp);
  if (moved) await storePcPlay(connection, entityId, null, { play: settled.playRevision, carry: settled.carryRevision });
  return { row: settled, currentHp, hp: maximum };
}

/**
 * After an inventory write under the entity's lock: brings the stat-block totals that worn items change
 * up to date, without a build revision, and settles maximum HP when the write changed what items add to it, which has
 * revisions of its own (the answer, for a caller that holds the row from before). Before a first build the stat block is
 * the GM's own. The rows `before` and `after` the write carry the `rules` of one read, so nothing but the write differs.
 */
export async function syncPcStatBlock(
  connection: PoolConnection, entityId: number, before: readonly PcInventoryRow[], rows: readonly PcInventoryRow[],
): Promise<SettledVitals | undefined> {
  const { build, play } = await readPcSheetRow(connection, entityId);
  if (!build) return;
  const stored = await readEntity(connection, entityId);
  if (!stored || stored.role !== "pc") return;
  const entity = dnd5eEntityDbToDomain(stored);
  const { con } = entity.abilityScores;
  const settled = pcMaximumBonus(build, con, before) === pcMaximumBonus(build, con, rows)
    ? undefined : await settleItemHitPoints(connection, entityId, entity, before, rows);
  const { ac, skills, saves, passivePerception, size, printedDetails } =
    pcStatBlockFields(build, calculatePcSheet(entity, build, play ?? initialPcPlayState(), rows), entity.abilityScores);
  const current = {
    ac: entity.ac, skills: entity.skills ?? {}, saves: entity.saves ?? {}, passivePerception: entity.passivePerception,
    size: size === undefined ? undefined : entity.size, printedDetails: entity.printedDetails ?? null, hp: entity.hp,
  };
  const next = { ac, skills, saves, passivePerception, size, printedDetails, hp: settled?.hp ?? entity.hp };
  if (!sameJson(current, next)) await updateEntity(connection, entityId, dnd5eEntityToWriteDb(next));
  if (play?.artificer && !sameJson(play, workshopGear(play, rows))) {
    const row = settled?.row ?? await lockPcSheetRow(connection, entityId);
    const updated = workshopGear(play, rows, !!await readLivePc(connection, entityId, row));
    const carried = updated.tempHp !== play.tempHp;
    const moved = settled && entity.hp !== settled.hp;
    const playRevision = row.playRevision + Number(!moved);
    const carryRevision = row.carryRevision + Number(carried && !moved);
    if (playRevision > PC_LIMITS.revision || carryRevision > PC_LIMITS.revision) throw revisionLimit();
    await storePcPlay(connection, entityId, updated, { play: playRevision, carry: carryRevision });
    return { row: { ...row, play: updated, playRevision, carryRevision }, currentHp: settled ? settled.currentHp : await readPcCurrentHp(connection, entityId) };
  }
  return settled;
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
 * Neither is a total the build itself gives, at the scores held before (`totals`) or saved now (`next`): the
 * Compendium editor recalculates its automatic values when a score changes.
 */
function adoptLegacyTotals<K extends string>(
  inputs: Partial<Record<K, PcModifierInput>>, legacy: Record<string, string> | null,
  shown: Record<string, string> | undefined, totals: Record<K, PcCalculatedModifier>, next: Record<K, PcCalculatedModifier>, keys: readonly K[],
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
    } else if (!sameTotal(text, totals[key]) && !sameTotal(text, next[key])) {
      inputs[key] = { ...inputs[key], totalOverride: text };
    }
  }
}

/** Stored current HP under a new maximum: lowered to it, never raised (null stays full). */
export const clampPcCurrentHp = (currentHp: number | null, maxHp: number): number | null =>
  currentHp !== null && currentHp > maxHp ? maxHp : currentHp;

const revisionLimit = () => new ConflictError("The revision limit has been reached.");

/**
 * The build once the own Constitution goes from `held` to `con` in a stat block. That moves no HP, so the credit follows, and
 * the levels a typed total counts. A maximum `typed` with it means what one typed in Details does: it holds the whole bonus at
 * the new score and every roll still owed.
 */
function withStatBlockVitals(build: PcBuild, held: number, con: number, rows: readonly PcInventoryRow[], typed: number | undefined): PcBuild {
  const settled: PcBuild = typed === undefined ? pcWithRebasedCovered(build, held, con, rows)
    : { ...build, ...(build.levels ? { levels: build.levels.map(pcSettledLevel) } : {}) };
  // An item counts for a level only once its roll is not owed, so a typed total reads the settled levels.
  const credit = typed === undefined ? pcRebasedCredit(build, held, con, rows, build.hpCredit)
    : pcSettledMaximum(settled, rows, { base: typed, credit: build.hpCredit, held, con, typed: true }).credit;
  const credited: PcBuild = { ...settled, hpCredit: credit };
  if (typed !== undefined && !credited.classes.length) credited.startingHitPoints = "keep";
  if (credit === 0) delete credited.hpCredit;
  return credited;
}

/**
 * Before a first build: the editor leaves an automatic number out or sends null, so one that was not typed, or not stored
 * yet, follows the save's scores and skills. A typed one stays.
 */
function withAutomaticPassivePerception(before: DnD5eEntityDetails, data: DnD5eEntityUpdateDB): DnD5eEntityUpdateDB {
  if (data.passive_perception === undefined ? hasTypedStatBlockNumber(before) : data.passive_perception !== null) return data;
  const next = {
    ...before, abilityScores: data.ability_scores ?? before.abilityScores,
    skills: data.skills === undefined ? before.skills : data.skills ?? undefined,
  };
  return { ...data, passive_perception: statBlockPassivePerception(next) };
}

export interface PcTemplateWrite {
  /** The template write to store, with the build's stat-block fields written through. */
  data: DnD5eEntityUpdateDB;
  /** After storing `data`, in the same transaction: advance the sheet's revisions for what changed. */
  finish(): Promise<void>;
}

/**
 * A legacy template save (the GM's entity editor) of a PC, inside that save's
 * transaction after the template claim locked the core and D&D rows.
 * - With a build, overlapping fields it changes update the build, and the build's fields are
 *   written through to the same save (see adoptLegacyTotals for skills and saves).
 * - With or without a build, a change to any template field a build save may replace
 *   (PC_BUILD_ENTITY_FIELDS) advances the build revision once, so an older build save is stale.
 * - A changed maximum HP clamps stored current HP and advances the play and carry revisions.
 * A change back to PC writes the sheet's fields again: what the NPC showed is not an edit, only what this save changes is.
 * While it is an NPC, or becomes one, a build only follows a new Constitution and a new maximum HP (`withStatBlockVitals`).
 * `loadRows` reads the carried rows with their `rules`, only for a character with a build.
 */
export async function syncPcBuildWithTemplateWrite(
  connection: PoolConnection, entityId: number, data: DnD5eEntityUpdateDB, loadRows: () => Promise<readonly PcInventoryRow[]>,
): Promise<PcTemplateWrite> {
  const stored = await readEntity(connection, entityId);
  const nextRole = data.role ?? stored?.role;
  const typedHp = data.hp !== undefined && data.hp !== stored?.hp ? data.hp : undefined;
  if (!stored || (stored.role !== "pc" && nextRole !== "pc" && typedHp === undefined
    && (data.ability_scores?.con ?? stored.ability_scores.con) === stored.ability_scores.con)) {
    return { data, finish: () => Promise.resolve() };
  }
  const row = await lockPcSheetRow(connection, entityId);
  const promoting = stored.role !== "pc" && data.role === "pc";
  if (promoting && !row.build) return { data, finish: () => Promise.resolve() };
  const demoting = stored.role === "pc" && data.role !== undefined && data.role !== "pc";
  if (stored.role === "pc" && (demoting || typedHp !== undefined) && await readLivePc(connection, entityId, row)) {
    throw new ConflictError(demoting ? "End the live encounter before changing the character's role."
      : "Change maximum HP on the live encounter board.");
  }

  const before = dnd5eEntityDbToDomain(stored);
  const { con } = before.abilityScores;
  const nextCon = data.ability_scores?.con ?? con;
  if (nextRole !== "pc") {
    if (!row.build || (nextCon === con && typedHp === undefined)) return { data, finish: () => Promise.resolve() };
    const followed = withStatBlockVitals(row.build, con, nextCon, await loadRows(), typedHp);
    return {
      data,
      finish: async () => {
        if (sameJson(followed, row.build)) return;
        if (row.buildRevision >= PC_LIMITS.revision) throw revisionLimit();
        await storePcBuild(connection, entityId, followed, row.buildRevision + 1);
      },
    };
  }

  let build = row.build;
  let synced = data;
  if (row.build) {
    const play = row.play ?? initialPcPlayState();
    const rows = await loadRows();
    const calculated = calculatePcSheet(before, row.build, play, rows);
    const rescored = data.ability_scores ? calculatePcSheet({ ...before, abilityScores: data.ability_scores }, row.build, play, rows) : calculated;
    const edited = structuredClone(row.build);
    const edits = (key: "languages" | "alignment") => data[key] !== undefined && !(promoting && sameJson(data[key] ?? null, before[key] ?? null));
    if (edits("languages")) edited.training.languages = [...(data.languages ?? [])];
    if (edits("alignment")) edited.story.alignment = data.alignment;
    if (data.skills !== undefined) adoptLegacyTotals(edited.skills, data.skills, before.skills, calculated.skills, rescored.skills, SKILLS);
    if (data.saves !== undefined) adoptLegacyTotals<PcAbility>(edited.saves, data.saves, before.saves, calculated.saves, rescored.saves, ABILITY_KEYS);
    if (data.ac !== undefined && data.ac !== before.ac && ![calculated.ac.total, rescored.ac.total].includes(data.ac)) edited.armor = { ...edited.armor, manual: data.ac };
    if (data.size !== undefined && data.size !== before.size && data.size !== calculated.size && pcVitalEffects(edited).size) {
      const size = PLAYER_CHARACTER_SIZES.find(candidate => candidate === data.size);
      if (!size) throw new ValidationError("Invalid entity data.", [{ path: "size", message: "Invalid character size." }]);
      edited.sizeOverride = size;
    }
    if (data.passive_perception !== undefined) {
      // The editor says what it means for a character: a number is typed, null is automatic. The save that makes an NPC a
      // character sends the number the NPC showed, so there only one that nothing else explains is typed.
      const typed = !promoting || (data.passive_perception !== (before.passivePerception ?? null)
        && ![calculated, rescored, calculatePcSheet({ ...before, abilityScores: data.ability_scores ?? before.abilityScores }, edited, play, rows)]
          .some(({ passivePerception }) => passivePerception.total === data.passive_perception));
      if (typed) edited.passivePerceptionOverride = data.passive_perception;
    }

    // A typed Constitution moves no HP: the credit follows what it takes from the items' part. A typed maximum holds what was owed.
    const credited = withStatBlockVitals(edited, con, nextCon, rows, typedHp);

    const next: DnD5eEntityDetails = {
      ...before,
      abilityScores: data.ability_scores ?? before.abilityScores,
      ac: data.ac ?? before.ac,
      skills: data.skills === undefined ? before.skills : data.skills ?? undefined,
      saves: data.saves === undefined ? before.saves : data.saves ?? undefined,
      passivePerception: data.passive_perception === undefined ? before.passivePerception : data.passive_perception ?? undefined,
    };
    const normalized = normalizePcBuildOverrides(credited, next, row.build);
    const issues = validatePcBuild(normalized);
    if (issues.length > 0) {
      throw new ValidationError("Invalid entity data.", issues.map(issue => ({ path: issue.field, message: issue.message })));
    }
    if (!sameJson(normalized, row.build)) build = normalized;
    const fields = pcStatBlockFields(normalized, calculatePcSheet(next, normalized, play, rows), next.abilityScores);
    synced = {
      ...data,
      languages: fields.languages,
      ...(fields.alignment !== undefined ? { alignment: fields.alignment } : {}),
      skills: fields.skills,
      saves: fields.saves,
      ac: fields.ac,
      ...(fields.size !== undefined ? { size: fields.size } : {}),
      passive_perception: fields.passivePerception,
      printed_details: fields.printedDetails,
    };
  } else {
    synced = withAutomaticPassivePerception(before, data);
  }

  return {
    data: synced,
    finish: async () => {
      const saved = await readEntity(connection, entityId);
      if (!saved) return;
      const after = dnd5eEntityDbToDomain(saved);
      const owned = (Object.keys(PC_BUILD_ENTITY_FIELDS) as (keyof typeof PC_BUILD_ENTITY_FIELDS)[])
        .some(key => !sameJson(before[key] ?? null, after[key] ?? null));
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
